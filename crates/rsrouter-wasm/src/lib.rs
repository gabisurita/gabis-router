use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use wasm_bindgen::prelude::*;

use brouter_rs::dsl::lookups::LookupData;
use brouter_rs::dsl::parser::Profile;
use brouter_rs::graph::routing_graph::RoutingGraph;
use brouter_rs::rd5::rd5_slice::{LazyRd5Provider, Rd5SegmentReader};
use brouter_rs::routing::nogo::{parse_lonlats, parse_nogo_polygons, parse_nogos};
use brouter_rs::routing::search::{AStarRouter, RoundTripOptions, RouteRequest, RoutingOptions};
use route_tools::{
    inspect_nearest_way, to_geojson_with_segments, GpxMatchRequest, MapMatchOptions,
    RouteMatcherExt,
};

struct JsRd5SegmentReader {
    size_fn: js_sys::Function,
    read_fn: js_sys::Function,
}

// WASM in the Web Worker executes on a single thread.
unsafe impl Send for JsRd5SegmentReader {}
unsafe impl Sync for JsRd5SegmentReader {}

impl Rd5SegmentReader for JsRd5SegmentReader {
    fn segment_len(&self, segment_name: &str) -> Option<u64> {
        let val = self
            .size_fn
            .call1(&JsValue::NULL, &JsValue::from_str(segment_name))
            .ok()?;
        let len = val.as_f64()?;
        if len > 0.0 {
            Some(len as u64)
        } else {
            None
        }
    }

    fn read_range(&self, segment_name: &str, start: u64, end: u64) -> std::io::Result<Vec<u8>> {
        let val = self
            .read_fn
            .call3(
                &JsValue::NULL,
                &JsValue::from_str(segment_name),
                &JsValue::from_f64(start as f64),
                &JsValue::from_f64(end as f64),
            )
            .map_err(|e| std::io::Error::other(format!("JS read_range failed: {e:?}")))?;
        let arr: js_sys::Uint8Array = val.unchecked_into();
        Ok(arr.to_vec())
    }
}

#[derive(Debug, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct WasmRouteOptions {
    alternative_idx: Option<usize>,
    nogos: Option<String>,
    polylines: Option<String>,
    polygons: Option<String>,
    straight: Option<String>,
    turn_instruction_mode: Option<i32>,
    start_direction: Option<f64>,
    force_start_direction: Option<bool>,
    max_nodes: Option<usize>,
}

#[derive(Debug, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct WasmRoundTripOptions {
    distance_m: Option<f64>,
    points: Option<usize>,
    start_direction_deg: Option<f64>,
    allow_samewayback: Option<bool>,
    nogos: Option<String>,
    polylines: Option<String>,
    polygons: Option<String>,
    turn_instruction_mode: Option<i32>,
    max_nodes: Option<usize>,
}

struct ResetCancelOnDrop<'a>(&'a AtomicBool);

impl Drop for ResetCancelOnDrop<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Relaxed);
    }
}

#[wasm_bindgen]
pub struct WasmRouter {
    lookups: Option<LookupData>,
    profiles: HashMap<String, Profile>,
    graph: RoutingGraph,
    router: AStarRouter,
    lazy_provider: Option<Arc<LazyRd5Provider>>,
    cancel_flag: AtomicBool,
}

impl Default for WasmRouter {
    fn default() -> Self {
        Self::new()
    }
}

#[wasm_bindgen]
impl WasmRouter {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        console_error_panic_hook::set_once();
        Self {
            lookups: None,
            profiles: HashMap::new(),
            graph: RoutingGraph::new(),
            router: AStarRouter::new(),
            lazy_provider: None,
            cancel_flag: AtomicBool::new(false),
        }
    }

    /// Signals cancellation for the current or next routing call.
    pub fn cancel(&self) {
        self.cancel_flag.store(true, Ordering::Relaxed);
    }

    /// Clears any pending cancellation flag.
    pub fn reset_cancel(&self) {
        self.cancel_flag.store(false, Ordering::Relaxed);
    }

    /// Returns the number of decoded `MicroCache` cells held in the lazy provider LRU cache.
    pub fn cached_cell_count(&self) -> usize {
        self.lazy_provider
            .as_ref()
            .map(|p| p.cached_cell_count())
            .unwrap_or(0)
    }

    /// Attaches JS callbacks `(size_fn(name) -> number, read_fn(name, start, end) -> Uint8Array)`
    /// for BRouter-style lazy on-demand `MicroCache` cell loading during waypoint snapping and A* search.
    pub fn set_segment_reader(&mut self, size_fn: js_sys::Function, read_fn: js_sys::Function) {
        let reader = Arc::new(JsRd5SegmentReader { size_fn, read_fn });
        let provider = Arc::new(LazyRd5Provider::new(reader));
        self.graph.set_cell_provider(Some(provider.clone()));
        self.lazy_provider = Some(provider);
    }

    /// Drains and returns the names of any `.rd5` segments (e.g. `"W5_N50"`) that were requested
    /// during lazy cell loading while not yet available in the Worker's Blob map.
    pub fn take_missing_segments(&self) -> Vec<String> {
        self.lazy_provider
            .as_ref()
            .map(|p| p.take_missing_segments())
            .unwrap_or_default()
    }

    /// Returns the number of `MicroCache` cells currently decoded in the graph.
    pub fn loaded_cell_count(&self) -> usize {
        self.graph.loaded_cell_count()
    }

    /// Returns the number of interned way and node descriptions currently held in the graph.
    pub fn description_count(&self) -> usize {
        self.graph.descriptions.len() + self.graph.node_descriptions.len()
    }

    /// Clears the loaded routing graph and segment index caches while preserving any attached lazy `CellProvider`.
    pub fn clear_graph(&mut self) {
        self.graph.clear_graph_data();
        if let Some(provider) = &self.lazy_provider {
            provider.clear_cache();
        }
    }

    /// Loads the lookups.dat dictionary from a string.
    pub fn load_lookups(&mut self, text: &str) -> Result<(), JsValue> {
        let lookups = LookupData::parse(text)
            .map_err(|e| JsValue::from_str(&format!("Failed to parse lookups: {e}")))?;
        self.lookups = Some(lookups);
        Ok(())
    }

    /// Loads a BRouter profile (.brf) text and evicts any superseded profile cost tables.
    pub fn load_profile(&mut self, name: &str, content: &str) -> Result<(), JsValue> {
        self.load_profile_with_params(name, content, None)
    }

    /// Loads a BRouter profile (.brf) text with optional JSON parameter overrides
    /// (for example `{"avoid_main_roads":"8"}`).
    pub fn load_profile_with_params(
        &mut self,
        name: &str,
        content: &str,
        params_json: Option<String>,
    ) -> Result<(), JsValue> {
        let Some(lookups) = &self.lookups else {
            return Err(JsValue::from_str("Lookups must be loaded before profiles"));
        };
        let params: Option<HashMap<String, String>> = match params_json.as_deref() {
            Some(s) if !s.trim().is_empty() => {
                let raw: HashMap<String, serde_json::Value> = serde_json::from_str(s)
                    .map_err(|e| JsValue::from_str(&format!("Invalid profile params JSON: {e}")))?;
                let map = raw
                    .into_iter()
                    .map(|(k, v)| {
                        let s = match v {
                            serde_json::Value::String(s) => s,
                            other => other.to_string(),
                        };
                        (k, s)
                    })
                    .collect();
                Some(map)
            }
            _ => None,
        };
        let profile = Profile::parse_with_params(name, content, lookups, params.as_ref())
            .map_err(|e| JsValue::from_str(&format!("Failed to parse profile {name}: {e}")))?;
        self.profiles.insert(name.to_string(), profile);
        self.prune_profile_cost_cache();
        Ok(())
    }

    /// Removes a loaded profile by name and evicts its cached cost table if unused.
    pub fn remove_profile(&mut self, name: &str) {
        if self.profiles.remove(name).is_some() {
            self.prune_profile_cost_cache();
        }
    }

    /// Returns the number of nodes currently loaded in the graph.
    pub fn node_count(&self) -> usize {
        self.graph.node_count()
    }

    /// Returns the number of edges currently loaded in the graph.
    pub fn edge_count(&self) -> usize {
        self.graph.edge_count()
    }

    /// Computes a route for given waypoints ("lon,lat|lon,lat") and returns a GeoJSON string.
    pub fn route(
        &mut self,
        waypoints_str: &str,
        profile_name: &str,
        alternative_idx: usize,
        nogos_str: Option<String>,
    ) -> Result<String, JsValue> {
        let opts = WasmRouteOptions {
            alternative_idx: Some(alternative_idx),
            nogos: nogos_str,
            ..Default::default()
        };
        self.route_internal(waypoints_str, profile_name, opts)
    }

    /// Computes a route with extended JSON options (`alternativeIdx`, `nogos`, `polylines`,
    /// `polygons`, `straight`, `turnInstructionMode`, `startDirection`, `forceStartDirection`,
    /// `maxNodes`) and returns a GeoJSON string.
    pub fn route_with_options(
        &mut self,
        waypoints_str: &str,
        profile_name: &str,
        options_json: Option<String>,
    ) -> Result<String, JsValue> {
        let opts: WasmRouteOptions = match options_json.as_deref() {
            Some(s) if !s.trim().is_empty() => serde_json::from_str(s)
                .map_err(|e| JsValue::from_str(&format!("Invalid route options JSON: {e}")))?,
            _ => WasmRouteOptions::default(),
        };
        self.route_internal(waypoints_str, profile_name, opts)
    }

    /// Computes a round-trip loop starting and ending at `(start_lon, start_lat)` with optional
    /// JSON options (`distanceM`, `points`, `startDirectionDeg`, `allowSamewayback`, `nogos`,
    /// `polylines`, `polygons`, `turnInstructionMode`, `maxNodes`) and returns a GeoJSON string.
    pub fn route_round_trip(
        &mut self,
        start_lon: f64,
        start_lat: f64,
        profile_name: &str,
        options_json: Option<String>,
    ) -> Result<String, JsValue> {
        let _reset_guard = ResetCancelOnDrop(&self.cancel_flag);
        let Some(lookups) = &self.lookups else {
            return Err(JsValue::from_str("Lookups not loaded"));
        };
        let Some(profile) = self.profiles.get(profile_name) else {
            return Err(JsValue::from_str(&format!(
                "Profile not found: {profile_name}"
            )));
        };
        let opts: WasmRoundTripOptions = match options_json.as_deref() {
            Some(s) if !s.trim().is_empty() => serde_json::from_str(s)
                .map_err(|e| JsValue::from_str(&format!("Invalid round-trip options JSON: {e}")))?,
            _ => WasmRoundTripOptions::default(),
        };
        let mut nogos = opts.nogos.as_deref().map(parse_nogos).unwrap_or_default();
        if let Some(ref polylines_str) = opts.polylines {
            nogos.extend(parse_nogo_polygons(polylines_str, false));
        }
        if let Some(ref polygons_str) = opts.polygons {
            nogos.extend(parse_nogo_polygons(polygons_str, true));
        }
        let rt_opts = RoundTripOptions {
            distance_m: opts.distance_m.unwrap_or(1_500.0),
            points: opts.points.unwrap_or(5),
            start_direction_deg: opts.start_direction_deg,
            allow_samewayback: opts.allow_samewayback.unwrap_or(false),
        };
        let route = self
            .router
            .route_round_trip(
                &mut self.graph,
                lookups,
                profile,
                (start_lon, start_lat),
                rt_opts,
                RoutingOptions {
                    nogos: &nogos,
                    turn_instruction_mode: opts.turn_instruction_mode,
                    cancel: Some(&self.cancel_flag),
                    max_nodes: opts.max_nodes,
                    ..Default::default()
                },
            )
            .map_err(|e| JsValue::from_str(&format!("Routing failed: {e}")))?;

        Ok(to_geojson_with_segments(&route, profile_name))
    }

    /// Snaps a GPX XML track to the road network, extracts the minimal set of waypoints
    /// required to reproduce the track within `tolerance_m` for `profile_name`, and returns
    /// a JSON string `{ "waypoints": [{"lon": ..., "lat": ...}], "route": <GeoJSON>, "report": <GpxMatchReport> }`.
    pub fn match_gpx_waypoints(
        &mut self,
        gpx_xml: &str,
        profile_name: &str,
        tolerance_m: f64,
    ) -> Result<String, JsValue> {
        let Some(lookups) = &self.lookups else {
            return Err(JsValue::from_str("Lookups not loaded"));
        };
        let Some(profile) = self.profiles.get(profile_name) else {
            return Err(JsValue::from_str(&format!(
                "Profile not found: {profile_name}"
            )));
        };
        let mut options = MapMatchOptions::default();
        if tolerance_m > 0.0 {
            options.deviation_tolerance_m = tolerance_m;
        }
        let matched = self
            .router
            .extract_gpx_waypoints_with_report(GpxMatchRequest {
                graph: &mut self.graph,
                lookups,
                profile,
                gpx_xml,
                options,
            })
            .map_err(|e| JsValue::from_str(&format!("Map-matching failed: {e}")))?;

        let wps_json: Vec<serde_json::Value> = matched
            .waypoints
            .into_iter()
            .map(|(lon, lat)| serde_json::json!({ "lon": lon, "lat": lat }))
            .collect();
        let route_val: serde_json::Value =
            serde_json::from_str(&to_geojson_with_segments(&matched.route, profile_name)).map_err(
                |e| JsValue::from_str(&format!("Failed to serialize route GeoJSON: {e}")),
            )?;

        let out = serde_json::json!({
            "waypoints": wps_json,
            "route": route_val,
            "report": matched.report,
        });
        Ok(out.to_string())
    }

    /// Inspects the nearest road or path edge within `max_distance_m` of `(lon, lat)`
    /// and returns a JSON string of [`PointWayInfo`] (or `"null"` if no way is within range).
    pub fn inspect_point(
        &mut self,
        lon: f64,
        lat: f64,
        max_distance_m: f64,
    ) -> Result<String, JsValue> {
        let Some(lookups) = &self.lookups else {
            return Err(JsValue::from_str("Lookups not loaded"));
        };
        let info = inspect_nearest_way(&mut self.graph, lookups, lon, lat, max_distance_m);
        serde_json::to_string(&info)
            .map_err(|e| JsValue::from_str(&format!("Failed to serialize point info: {e}")))
    }
}

impl WasmRouter {
    fn route_internal(
        &mut self,
        waypoints_str: &str,
        profile_name: &str,
        opts: WasmRouteOptions,
    ) -> Result<String, JsValue> {
        let _reset_guard = ResetCancelOnDrop(&self.cancel_flag);
        let Some(lookups) = &self.lookups else {
            return Err(JsValue::from_str("Lookups not loaded"));
        };
        let Some(profile) = self.profiles.get(profile_name) else {
            return Err(JsValue::from_str(&format!(
                "Profile not found: {profile_name}"
            )));
        };

        let parsed = parse_lonlats(waypoints_str, opts.straight.as_deref())
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
        let mut nogos = opts.nogos.as_deref().map(parse_nogos).unwrap_or_default();
        if let Some(ref polylines_str) = opts.polylines {
            nogos.extend(parse_nogo_polygons(polylines_str, false));
        }
        if let Some(ref polygons_str) = opts.polygons {
            nogos.extend(parse_nogo_polygons(polygons_str, true));
        }

        let route = self
            .router
            .route(RouteRequest {
                graph: &mut self.graph,
                lookups,
                profile,
                waypoints: &parsed.waypoints,
                options: RoutingOptions {
                    alternative_idx: opts.alternative_idx.unwrap_or(0),
                    nogos: &nogos,
                    start_direction: opts.start_direction,
                    force_start_direction: opts.force_start_direction.unwrap_or(false),
                    turn_instruction_mode: opts.turn_instruction_mode,
                    direct_legs: &parsed.direct_legs,
                    cancel: Some(&self.cancel_flag),
                    max_nodes: opts.max_nodes,
                    timeout: None,
                },
            })
            .map_err(|e| JsValue::from_str(&format!("Routing failed: {e}")))?;

        Ok(to_geojson_with_segments(&route, profile_name))
    }

    fn prune_profile_cost_cache(&self) {
        let active_hashes: HashSet<u64> = self.profiles.values().map(|p| p.content_hash).collect();
        if let Ok(mut cache) = self.graph.profile_cost_cache.write() {
            let before = cache.len();
            cache.retain(|hash, _| active_hashes.contains(hash));
            if cache.len() < before {
                cache.shrink_to_fit();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{WasmRoundTripOptions, WasmRouteOptions};

    #[test]
    fn test_wasm_options_deserialization() {
        let route_opts: WasmRouteOptions = serde_json::from_str(
            r#"{
                "alternativeIdx": 2,
                "nogos": "-0.14,51.46,50",
                "polylines": "-0.14,51.46,-0.13,51.47",
                "polygons": "-0.14,51.46,-0.13,51.46,-0.13,51.47",
                "straight": "0",
                "turnInstructionMode": 2,
                "startDirection": 90.0,
                "forceStartDirection": true,
                "maxNodes": 50000
            }"#,
        )
        .unwrap();
        assert_eq!(route_opts.alternative_idx, Some(2));
        assert_eq!(route_opts.turn_instruction_mode, Some(2));
        assert_eq!(route_opts.start_direction, Some(90.0));
        assert_eq!(route_opts.force_start_direction, Some(true));
        assert_eq!(route_opts.max_nodes, Some(50_000));
        assert!(route_opts.polygons.is_some());

        let rt_opts: WasmRoundTripOptions = serde_json::from_str(
            r#"{
                "distanceM": 2500.0,
                "points": 6,
                "startDirectionDeg": 135.0,
                "allowSamewayback": false,
                "turnInstructionMode": 3
            }"#,
        )
        .unwrap();
        assert_eq!(rt_opts.distance_m, Some(2_500.0));
        assert_eq!(rt_opts.points, Some(6));
        assert_eq!(rt_opts.start_direction_deg, Some(135.0));
        assert_eq!(rt_opts.allow_samewayback, Some(false));
        assert_eq!(rt_opts.turn_instruction_mode, Some(3));
    }
}
