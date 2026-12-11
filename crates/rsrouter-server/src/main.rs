use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use clap::Parser;
use mimalloc::MiMalloc;
use tracing_subscriber::EnvFilter;

use rsrouter_server::api::{create_router, DEFAULT_CORS_ORIGINS};
use rsrouter_server::state::{
    SegmentSource, ServerConfig, ServerState, DEFAULT_CELL_CACHE_CAPACITY, DEFAULT_MAX_CONCURRENCY,
    DEFAULT_MAX_GRAPH_CELLS, DEFAULT_MAX_GRAPH_DESCRIPTIONS, DEFAULT_MAX_NODES, DEFAULT_MAX_QUEUE,
    DEFAULT_MAX_ROUTE_KM, DEFAULT_TIMEOUT_SECS,
};

#[global_allocator]
static GLOBAL: MiMalloc = MiMalloc;

#[derive(Parser, Debug)]
#[command(
    name = "rsrouter-server",
    about = "HTTP routing API server for Gabi's Router"
)]
struct Cli {
    /// Host address to bind to
    #[arg(long, env = "RSROUTER_HOST", default_value = "0.0.0.0")]
    host: String,

    /// Port to listen on
    #[arg(short, long, env = "RSROUTER_PORT", default_value_t = 8080)]
    port: u16,

    /// Local directory containing .rd5 segment files (disables R2 mode when set)
    #[arg(long, env = "RSROUTER_SEGMENTS_DIR")]
    segments_dir: Option<PathBuf>,

    /// Base URL for remote .rd5 files supporting HTTP Range requests
    #[arg(
        long,
        env = "RSROUTER_R2_BASE_URL",
        default_value = "https://tiles.surita.dev/segments4"
    )]
    r2_base_url: String,

    /// Local cache directory for 1-degree RD5 squares downloaded from R2
    #[arg(long, env = "RSROUTER_CACHE_DIR", default_value = "/cache")]
    cache_dir: PathBuf,

    /// Maximum disk usage (MiB) for cached 1-degree RD5 squares
    #[arg(long, env = "RSROUTER_MAX_CACHE_MB", default_value_t = 5500)]
    max_cache_mb: u64,

    /// Directory containing .brf profiles and lookups.dat
    #[arg(long, env = "RSROUTER_PROFILES_DIR", default_value = "profiles")]
    profiles_dir: PathBuf,

    /// Maximum number of concurrent routing / map-matching operations
    #[arg(
        long,
        env = "RSROUTER_MAX_CONCURRENCY",
        default_value_t = DEFAULT_MAX_CONCURRENCY
    )]
    max_concurrency: usize,

    /// Maximum queued requests waiting for a worker before returning 503
    #[arg(
        long,
        env = "RSROUTER_MAX_QUEUE",
        default_value_t = DEFAULT_MAX_QUEUE
    )]
    max_queue: usize,

    /// Maximum decoded MicroCache cells held in the shared LRU cache
    #[arg(
        long,
        env = "RSROUTER_CELL_CACHE_CAPACITY",
        default_value_t = DEFAULT_CELL_CACHE_CAPACITY
    )]
    cell_cache_capacity: usize,

    /// Per-request routing timeout in seconds
    #[arg(
        long,
        env = "RSROUTER_TIMEOUT_SECS",
        default_value_t = DEFAULT_TIMEOUT_SECS
    )]
    timeout_secs: u64,

    /// Maximum popped A* nodes per search pass (0 disables cap)
    #[arg(
        long,
        env = "RSROUTER_MAX_NODES",
        default_value_t = DEFAULT_MAX_NODES
    )]
    max_nodes: usize,

    /// Maximum straight-line route distance in km (0 disables cap)
    #[arg(
        long,
        env = "RSROUTER_MAX_ROUTE_KM",
        default_value_t = DEFAULT_MAX_ROUTE_KM
    )]
    max_route_km: f64,

    /// Comma-separated allowed CORS origins (use "*" to allow any origin)
    #[arg(long, env = "RSROUTER_CORS_ORIGINS")]
    cors_origins: Option<String>,
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| EnvFilter::new("rsrouter_server=info")),
        )
        .init();

    let cli = Cli::parse();

    let segment_source = if let Some(dir) = cli.segments_dir {
        tracing::info!(dir = %dir.display(), "Using local .rd5 segments directory");
        SegmentSource::LocalDir(dir)
    } else {
        tracing::info!(
            base_url = %cli.r2_base_url,
            cache_dir = %cli.cache_dir.display(),
            max_cache_mb = cli.max_cache_mb,
            "Using HTTP Range 1-degree square cache"
        );
        SegmentSource::R2 {
            base_url: cli.r2_base_url,
            cache_dir: cli.cache_dir,
            max_cache_bytes: cli.max_cache_mb.saturating_mul(1024 * 1024),
        }
    };

    let config = ServerConfig {
        segment_source,
        profiles_dir: cli.profiles_dir,
        max_concurrency: cli.max_concurrency,
        max_queue: cli.max_queue,
        cell_cache_capacity: cli.cell_cache_capacity,
        max_graph_cells: DEFAULT_MAX_GRAPH_CELLS,
        max_graph_descriptions: DEFAULT_MAX_GRAPH_DESCRIPTIONS,
        request_timeout: Duration::from_secs(cli.timeout_secs.max(1)),
        max_nodes: (cli.max_nodes > 0).then_some(cli.max_nodes),
        max_route_km: (cli.max_route_km > 0.0 && cli.max_route_km.is_finite())
            .then_some(cli.max_route_km),
    };

    let state = Arc::new(ServerState::from_config(config)?);
    let cors_origins: Vec<String> = match cli.cors_origins {
        Some(raw) => raw
            .split(',')
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect(),
        None => DEFAULT_CORS_ORIGINS.iter().map(|s| s.to_string()).collect(),
    };

    let app = create_router(state, &cors_origins);
    let addr: SocketAddr = format!("{}:{}", cli.host, cli.port).parse()?;
    let listener = tokio::net::TcpListener::bind(&addr).await?;
    tracing::info!(%addr, "rsrouter-server listening");

    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await?;
    Ok(())
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };

    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut sig) =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            sig.recv().await;
        }
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        () = ctrl_c => {},
        () = terminate => {},
    }
    tracing::info!("Shutdown signal received");
}
