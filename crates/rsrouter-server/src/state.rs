//! Shared server state, profile cache, and bounded worker `RoutingGraph` pool.

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;

use tokio::sync::{OwnedSemaphorePermit, Semaphore};

use brouter_rs::dsl::lookups::LookupData;
use brouter_rs::dsl::parser::Profile;
use brouter_rs::graph::routing_graph::{CellProvider, RoutingGraph};
use brouter_rs::rd5::rd5_slice::{FileRd5SegmentReader, LazyRd5Provider, Rd5SegmentReader};
use brouter_rs::routing::search::AStarRouter;

use crate::r2_reader::R2SquareSegmentReader;

pub const DEFAULT_MAX_CONCURRENCY: usize = 3;
pub const DEFAULT_MAX_QUEUE: usize = 16;
pub const DEFAULT_CELL_CACHE_CAPACITY: usize = 1024;
pub const DEFAULT_MAX_GRAPH_CELLS: usize = 2500;
pub const DEFAULT_MAX_GRAPH_DESCRIPTIONS: usize = 250_000;
pub const DEFAULT_TIMEOUT_SECS: u64 = 60;
pub const DEFAULT_MAX_NODES: usize = 12_000_000;
pub const DEFAULT_MAX_ROUTE_KM: f64 = 1500.0;
pub const MAX_CUSTOM_PROFILE_BYTES: usize = 128 * 1024;

#[derive(Debug, Clone)]
pub enum SegmentSource {
    LocalDir(PathBuf),
    R2 {
        base_url: String,
        cache_dir: PathBuf,
        max_cache_bytes: u64,
    },
}

#[derive(Debug, Clone)]
pub struct ServerConfig {
    pub segment_source: SegmentSource,
    pub profiles_dir: PathBuf,
    pub max_concurrency: usize,
    pub max_queue: usize,
    pub cell_cache_capacity: usize,
    pub max_graph_cells: usize,
    pub max_graph_descriptions: usize,
    pub request_timeout: Duration,
    pub max_nodes: Option<usize>,
    pub max_route_km: Option<f64>,
}

#[derive(Debug)]
pub enum AcquireError {
    Busy,
    ShuttingDown,
}

pub struct ServerState {
    pub source_kind: &'static str,
    pub profiles_dir: PathBuf,
    pub lookups: Arc<LookupData>,
    pub builtin_profiles: RwLock<HashMap<String, Arc<Profile>>>,
    pub provider: Arc<LazyRd5Provider>,
    pub router: AStarRouter,
    pub request_timeout: Duration,
    pub max_nodes: Option<usize>,
    pub max_route_km: Option<f64>,
    max_graph_cells: usize,
    max_graph_descriptions: usize,
    queue_sem: Arc<Semaphore>,
    concurrency_sem: Arc<Semaphore>,
    idle_graphs: Arc<Mutex<Vec<RoutingGraph>>>,
}

impl ServerState {
    pub fn from_config(config: ServerConfig) -> Result<Self, Box<dyn std::error::Error>> {
        let lookups_path = config.profiles_dir.join("lookups.dat");
        let lookups = Arc::new(LookupData::load_from_file(&lookups_path)?);

        let (source_kind, reader): (&'static str, Arc<dyn Rd5SegmentReader>) =
            match config.segment_source {
                SegmentSource::LocalDir(dir) => ("local", Arc::new(FileRd5SegmentReader::new(dir))),
                SegmentSource::R2 {
                    base_url,
                    cache_dir,
                    max_cache_bytes,
                } => (
                    "r2",
                    Arc::new(R2SquareSegmentReader::new(
                        base_url,
                        cache_dir,
                        max_cache_bytes,
                    )?),
                ),
            };

        let provider = Arc::new(LazyRd5Provider::with_cell_cache_capacity(
            reader,
            config.cell_cache_capacity,
        ));
        let max_concurrency = config.max_concurrency.max(1);
        let max_in_flight = max_concurrency.saturating_add(config.max_queue);

        Ok(Self {
            source_kind,
            profiles_dir: config.profiles_dir,
            lookups,
            builtin_profiles: RwLock::new(HashMap::new()),
            provider,
            router: AStarRouter::new(),
            request_timeout: config.request_timeout,
            max_nodes: config.max_nodes,
            max_route_km: config.max_route_km,
            max_graph_cells: config.max_graph_cells,
            max_graph_descriptions: config.max_graph_descriptions,
            queue_sem: Arc::new(Semaphore::new(max_in_flight)),
            concurrency_sem: Arc::new(Semaphore::new(max_concurrency)),
            idle_graphs: Arc::new(Mutex::new(Vec::with_capacity(max_concurrency))),
        })
    }

    pub fn resolve_profile(
        &self,
        profile_name: &str,
        profile_dsl: Option<&str>,
    ) -> Result<(Arc<Profile>, bool), String> {
        if let Some(dsl) = profile_dsl {
            if dsl.len() > MAX_CUSTOM_PROFILE_BYTES {
                return Err(format!(
                    "Custom profile exceeds maximum size ({MAX_CUSTOM_PROFILE_BYTES} bytes)"
                ));
            }
            let label = sanitize_profile_label(profile_name);
            let parsed = Profile::parse(&label, dsl, &self.lookups)
                .map_err(|e| format!("Failed to parse profile {label}: {e}"))?;
            return Ok((Arc::new(parsed), true));
        }

        if !is_valid_profile_name(profile_name) {
            return Err(format!("Invalid profile name: {profile_name}"));
        }

        {
            let cache = self
                .builtin_profiles
                .read()
                .unwrap_or_else(|e| e.into_inner());
            if let Some(prof) = cache.get(profile_name) {
                return Ok((Arc::clone(prof), false));
            }
        }

        let prof_path = self.profiles_dir.join(format!("{profile_name}.brf"));
        if !prof_path.exists() {
            return Err(format!("Profile not found: {profile_name}"));
        }

        let parsed = Profile::load_from_file(&prof_path, &self.lookups)
            .map_err(|e| format!("Failed to parse profile {profile_name}: {e}"))?;
        let arc_prof = Arc::new(parsed);
        self.builtin_profiles
            .write()
            .unwrap_or_else(|e| e.into_inner())
            .insert(profile_name.to_string(), Arc::clone(&arc_prof));
        Ok((arc_prof, false))
    }

    pub fn builtin_profile_hashes(&self) -> HashSet<u64> {
        self.builtin_profiles
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .values()
            .map(|p| p.content_hash)
            .collect()
    }

    pub async fn acquire_graph(self: &Arc<Self>) -> Result<PooledGraph, AcquireError> {
        let queue_permit = Arc::clone(&self.queue_sem)
            .try_acquire_owned()
            .map_err(|_| AcquireError::Busy)?;

        let run_permit = Arc::clone(&self.concurrency_sem)
            .acquire_owned()
            .await
            .map_err(|_| AcquireError::ShuttingDown)?;

        let mut graph = self
            .idle_graphs
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .pop()
            .unwrap_or_else(|| {
                let provider: Arc<dyn CellProvider> =
                    Arc::clone(&self.provider) as Arc<dyn CellProvider>;
                RoutingGraph::with_cell_provider(provider)
            });

        if graph.loaded_cell_count() > self.max_graph_cells
            || (graph.descriptions.len() + graph.node_descriptions.len())
                > self.max_graph_descriptions
        {
            graph.clear_graph_data();
        }

        Ok(PooledGraph {
            state: Arc::clone(self),
            graph: Some(graph),
            _run_permit: run_permit,
            _queue_permit: queue_permit,
        })
    }
}

/// RAII handle owning concurrency/queue permits and a pooled `RoutingGraph`.
pub struct PooledGraph {
    state: Arc<ServerState>,
    graph: Option<RoutingGraph>,
    _run_permit: OwnedSemaphorePermit,
    _queue_permit: OwnedSemaphorePermit,
}

impl PooledGraph {
    pub fn graph_mut(&mut self) -> &mut RoutingGraph {
        self.graph.as_mut().expect("pooled graph missing")
    }

    /// Evicts transient custom profile cost tables so repeated custom or robustness probes
    /// do not grow `profile_cost_cache` without bound.
    pub fn prune_custom_profile_costs(&mut self, custom_hash: Option<u64>) {
        let Some(g) = self.graph.as_mut() else {
            return;
        };
        let keep = self.state.builtin_profile_hashes();
        if let Ok(mut cache) = g.profile_cost_cache.write() {
            if let Some(h) = custom_hash {
                if !keep.contains(&h) {
                    cache.remove(&h);
                }
            }
            if cache.len() > keep.len() + 4 {
                cache.retain(|hash, _| keep.contains(hash));
                cache.shrink_to_fit();
            }
        }
    }
}

impl Drop for PooledGraph {
    fn drop(&mut self) {
        if let Some(mut graph) = self.graph.take() {
            // Do not recycle a graph that may have been partially mutated during a panic unwind.
            if std::thread::panicking() {
                return;
            }
            if graph.loaded_cell_count() > self.state.max_graph_cells
                || (graph.descriptions.len() + graph.node_descriptions.len())
                    > self.state.max_graph_descriptions
            {
                graph.clear_graph_data();
            }
            self.state
                .idle_graphs
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .push(graph);
        }
    }
}

pub fn is_valid_profile_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 128
        && !name.starts_with('.')
        && !name.contains("..")
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
}

pub fn sanitize_profile_label(raw: &str) -> String {
    let cleaned: String = raw.chars().filter(|c| !c.is_control()).take(128).collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        "custom".to_string()
    } else {
        trimmed.to_string()
    }
}
