use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use axum::body::Body;
use axum::extract::{Path as AxumPath, State};
use axum::http::{header, HeaderMap, Request, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::Router;
use http_body_util::BodyExt;
use tower::ServiceExt;

use brouter_rs::rd5::rd5_slice::Rd5SegmentReader;
use rsrouter_server::api::{create_router, DEFAULT_CORS_ORIGINS};
use rsrouter_server::r2_reader::R2SquareSegmentReader;
use rsrouter_server::state::{
    SegmentSource, ServerConfig, ServerState, DEFAULT_CELL_CACHE_CAPACITY, DEFAULT_MAX_CONCURRENCY,
    DEFAULT_MAX_GRAPH_CELLS, DEFAULT_MAX_GRAPH_DESCRIPTIONS, DEFAULT_MAX_NODES, DEFAULT_MAX_QUEUE,
    DEFAULT_MAX_ROUTE_KM, DEFAULT_TIMEOUT_SECS,
};

fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .parent()
        .unwrap()
        .to_path_buf()
}

fn temp_test_dir(tag: &str) -> PathBuf {
    static SEQ: AtomicUsize = AtomicUsize::new(1);
    let n = SEQ.fetch_add(1, Ordering::Relaxed);
    let dir = std::env::temp_dir().join(format!(
        "rsrouter_server_test_{}_{}_{}",
        tag,
        std::process::id(),
        n
    ));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

struct MockRangeState {
    files: HashMap<String, Vec<u8>>,
    file_paths: HashMap<String, PathBuf>,
    redirect_segments: Vec<String>,
    requests: AtomicUsize,
}

async fn mock_range_handler(
    State(state): State<Arc<MockRangeState>>,
    AxumPath(filename): AxumPath<String>,
    headers: HeaderMap,
) -> Response {
    state.requests.fetch_add(1, Ordering::SeqCst);

    if state.redirect_segments.contains(&filename) {
        return Response::builder()
            .status(StatusCode::FOUND)
            .header(header::LOCATION, "http://127.0.0.1:1/forbidden")
            .body(Body::empty())
            .unwrap();
    }

    let total_len: u64 = if let Some(buf) = state.files.get(&filename) {
        buf.len() as u64
    } else if let Some(path) = state.file_paths.get(&filename) {
        match fs::metadata(path) {
            Ok(m) => m.len(),
            Err(_) => return StatusCode::NOT_FOUND.into_response(),
        }
    } else {
        return StatusCode::NOT_FOUND.into_response();
    };

    let Some(range_val) = headers
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("bytes="))
    else {
        return StatusCode::BAD_REQUEST.into_response();
    };

    let Some((s_str, e_str)) = range_val.split_once('-') else {
        return StatusCode::RANGE_NOT_SATISFIABLE.into_response();
    };
    let Ok(start) = s_str.parse::<u64>() else {
        return StatusCode::RANGE_NOT_SATISFIABLE.into_response();
    };
    let Ok(end_inc) = e_str.parse::<u64>() else {
        return StatusCode::RANGE_NOT_SATISFIABLE.into_response();
    };
    if start > end_inc || end_inc >= total_len {
        return StatusCode::RANGE_NOT_SATISFIABLE.into_response();
    }
    let len = (end_inc - start + 1) as usize;
    let slice = if let Some(buf) = state.files.get(&filename) {
        buf[start as usize..=end_inc as usize].to_vec()
    } else {
        use std::os::unix::fs::FileExt;
        let file = fs::File::open(&state.file_paths[&filename]).unwrap();
        let mut out = vec![0u8; len];
        file.read_exact_at(&mut out, start).unwrap();
        out
    };

    Response::builder()
        .status(StatusCode::PARTIAL_CONTENT)
        .header(
            header::CONTENT_RANGE,
            format!("bytes {start}-{end_inc}/{total_len}"),
        )
        .header(header::CONTENT_LENGTH, len.to_string())
        .body(Body::from(slice))
        .unwrap()
}

async fn start_mock_range_server(state: Arc<MockRangeState>) -> String {
    let app = Router::new()
        .route("/segments4/:file", get(mock_range_handler))
        .with_state(state);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    format!("http://{addr}/segments4")
}

/// Builds a synthetic RD5 layout with 25 square index slots, 3 populated squares, and a 113-byte trailer.
fn make_synthetic_rd5(square_sizes: &[(usize, usize)]) -> Vec<u8> {
    let mut header = [0u8; 200];
    let mut body: Vec<u8> = Vec::new();
    let mut size_map = HashMap::new();
    for &(idx, sz) in square_sizes {
        size_map.insert(idx, sz);
    }

    let mut cursor = 200u64;
    for sq_idx in 0..25 {
        let sz = size_map.get(&sq_idx).copied().unwrap_or(0);
        for offset in 0..sz {
            body.push(((sq_idx * 31 + offset * 7) & 0xff) as u8);
        }
        cursor += sz as u64;
        header[sq_idx * 8..(sq_idx + 1) * 8].copy_from_slice(&cursor.to_be_bytes());
    }

    let trailer: Vec<u8> = (0..113u8).map(|i| i.wrapping_mul(3)).collect();

    let mut full = Vec::with_capacity(200 + body.len() + trailer.len());
    full.extend_from_slice(&header);
    full.extend_from_slice(&body);
    full.extend_from_slice(&trailer);
    full
}

fn local_test_router() -> Router {
    let root = repo_root();
    let config = ServerConfig {
        segment_source: SegmentSource::LocalDir(root.join("data/segments4")),
        profiles_dir: root.join("profiles"),
        max_concurrency: DEFAULT_MAX_CONCURRENCY,
        max_queue: DEFAULT_MAX_QUEUE,
        cell_cache_capacity: DEFAULT_CELL_CACHE_CAPACITY,
        max_graph_cells: DEFAULT_MAX_GRAPH_CELLS,
        max_graph_descriptions: DEFAULT_MAX_GRAPH_DESCRIPTIONS,
        request_timeout: Duration::from_secs(DEFAULT_TIMEOUT_SECS),
        max_nodes: Some(DEFAULT_MAX_NODES),
        max_route_km: Some(DEFAULT_MAX_ROUTE_KM),
    };
    let state = Arc::new(ServerState::from_config(config).unwrap());
    let origins: Vec<String> = DEFAULT_CORS_ORIGINS.iter().map(|s| s.to_string()).collect();
    create_router(state, &origins)
}

#[tokio::test]
async fn test_r2_square_reader_caching_eviction_and_security() {
    let rd5 = make_synthetic_rd5(&[(0, 4096), (1, 4096), (2, 4096)]);
    let mut files = HashMap::new();
    files.insert("W5_N50.rd5".to_string(), rd5.clone());

    let mock_state = Arc::new(MockRangeState {
        files,
        file_paths: HashMap::new(),
        redirect_segments: vec!["E0_N50.rd5".to_string()],
        requests: AtomicUsize::new(0),
    });
    let base_url = start_mock_range_server(Arc::clone(&mock_state)).await;
    let cache_dir = temp_test_dir("r2_evict");

    // Allow at most 2 squares (8192 bytes) on disk so reading a 3rd evicts the 1st.
    let reader = R2SquareSegmentReader::new(base_url, &cache_dir, 8192).unwrap();

    // Run blocking reader calls on spawn_blocking so mock server can serve on the runtime.
    let rd5_copy = rd5.clone();
    let mock_copy = Arc::clone(&mock_state);
    let cache_dir_copy = cache_dir.clone();
    tokio::task::spawn_blocking(move || {
        // Invalid names must never touch the network.
        assert_eq!(reader.segment_len("../etc/passwd"), None);
        assert_eq!(reader.segment_len("E05_N50"), None);
        assert_eq!(reader.segment_len("W0_N50"), None);
        assert_eq!(reader.segment_len("E200_N50"), None);
        assert_eq!(mock_copy.requests.load(Ordering::SeqCst), 0);

        // Redirects must not be followed (SSRF protection).
        assert_eq!(reader.segment_len("E0_N50"), None);

        // Missing segment gets negatively cached after 1 request.
        let before_missing = mock_copy.requests.load(Ordering::SeqCst);
        assert_eq!(reader.segment_len("E10_N50"), None);
        assert_eq!(reader.segment_len("E10_N50"), None);
        assert_eq!(
            mock_copy.requests.load(Ordering::SeqCst),
            before_missing + 1
        );

        // Probing length + reading 200-byte header must cost only 1 HTTP request total.
        let reqs_before = mock_copy.requests.load(Ordering::SeqCst);
        assert_eq!(reader.segment_len("W5_N50"), Some(rd5_copy.len() as u64));
        let hdr = reader.read_range("W5_N50", 0, 200).unwrap();
        assert_eq!(hdr, &rd5_copy[0..200]);
        assert_eq!(mock_copy.requests.load(Ordering::SeqCst), reqs_before + 1);

        // Reading multiple slices inside square 0 triggers only 1 square download.
        let sq0_start = 200u64;
        let s1 = reader
            .read_range("W5_N50", sq0_start, sq0_start + 64)
            .unwrap();
        let s2 = reader
            .read_range("W5_N50", sq0_start + 500, sq0_start + 750)
            .unwrap();
        let s3 = reader
            .read_range("W5_N50", sq0_start + 4000, sq0_start + 4096)
            .unwrap();
        assert_eq!(s1, &rd5_copy[sq0_start as usize..(sq0_start + 64) as usize]);
        assert_eq!(
            s2,
            &rd5_copy[(sq0_start + 500) as usize..(sq0_start + 750) as usize]
        );
        assert_eq!(
            s3,
            &rd5_copy[(sq0_start + 4000) as usize..(sq0_start + 4096) as usize]
        );
        assert_eq!(mock_copy.requests.load(Ordering::SeqCst), reqs_before + 2);

        // Read trailer twice -> cached after 1 fetch.
        let trailer_start = 200 + 3 * 4096;
        let t1 = reader
            .read_range("W5_N50", trailer_start, trailer_start + 113)
            .unwrap();
        let t2 = reader
            .read_range("W5_N50", trailer_start, trailer_start + 113)
            .unwrap();
        assert_eq!(t1, &rd5_copy[trailer_start as usize..]);
        assert_eq!(t1, t2);
        assert_eq!(mock_copy.requests.load(Ordering::SeqCst), reqs_before + 3);

        // Read square 1 and square 2 -> square 0 should be evicted to respect 8192-byte budget.
        let sq1_start = 200 + 4096;
        let sq2_start = 200 + 2 * 4096;
        assert_eq!(
            reader
                .read_range("W5_N50", sq1_start, sq1_start + 32)
                .unwrap(),
            &rd5_copy[sq1_start as usize..(sq1_start + 32) as usize]
        );
        assert_eq!(
            reader
                .read_range("W5_N50", sq2_start, sq2_start + 32)
                .unwrap(),
            &rd5_copy[sq2_start as usize..(sq2_start + 32) as usize]
        );
        assert!(!cache_dir_copy.join("W5_N50_sq00.bin").exists());
        assert!(cache_dir_copy.join("W5_N50_sq01.bin").exists());
        assert!(cache_dir_copy.join("W5_N50_sq02.bin").exists());
    })
    .await
    .unwrap();

    let _ = fs::remove_dir_all(&cache_dir);
}

#[tokio::test]
async fn test_api_health_security_headers_and_validation() {
    let app = local_test_router();

    // Health + security headers
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/health")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(
        res.headers().get(header::X_CONTENT_TYPE_OPTIONS).unwrap(),
        "nosniff"
    );
    assert_eq!(
        res.headers().get(header::CACHE_CONTROL).unwrap(),
        "no-store"
    );
    let body = res.into_body().collect().await.unwrap().to_bytes();
    let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(json["status"], "ok");
    assert_eq!(json["source"], "local");

    // Profile validation: valid vs invalid
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/profile/validate")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({
                        "content": "---context:global\n---context:way\nassign costfactor = 1\n---context:node\nassign initialcost = 0\n"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let json: serde_json::Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(json["ok"], true);

    // Reject path traversal profile name
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/route")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({
                        "waypoints": [
                            {"lat": 51.462414, "lon": -0.143613},
                            {"lat": 51.544998, "lon": -0.055296}
                        ],
                        "profile": "../lookups"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::BAD_REQUEST);

    // Reject cross-continental route distance (> 1500 km)
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/route")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({
                        "waypoints": [
                            {"lat": 51.5074, "lon": -0.1278},
                            {"lat": -23.5505, "lon": -46.6333}
                        ],
                        "profile": "fastbike"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::BAD_REQUEST);

    // Reject invalid inspect coordinates
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/inspect?lon=999&lat=51.5")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::BAD_REQUEST);

    // Reject oversized /api/route payload (> 256 KiB) with 413 Payload Too Large
    let huge_body = format!(
        "{{\"waypoints\":[{{\"lat\":51.5,\"lon\":-0.1}},{{\"lat\":51.51,\"lon\":-0.11}}],\"profile\":\"fastbike\",\"profileDsl\":\"{}\"}}",
        "a".repeat(300 * 1024)
    );
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/route")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(huge_body))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::PAYLOAD_TOO_LARGE);

    // Reject cross-continental GPX before acquiring a worker
    let huge_gpx = "<gpx><trk><trkseg><trkpt lat=\"51.5\" lon=\"-0.1\"/><trkpt lat=\"-23.5\" lon=\"-46.6\"/></trkseg></trk></gpx>";
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/match-gpx")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({
                        "gpxXml": huge_gpx,
                        "profile": "fastbike"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn test_api_queue_saturation_returns_503_with_retry_after() {
    let root = repo_root();
    let config = ServerConfig {
        segment_source: SegmentSource::LocalDir(root.join("data/segments4")),
        profiles_dir: root.join("profiles"),
        max_concurrency: 1,
        max_queue: 0,
        cell_cache_capacity: 64,
        max_graph_cells: DEFAULT_MAX_GRAPH_CELLS,
        max_graph_descriptions: DEFAULT_MAX_GRAPH_DESCRIPTIONS,
        request_timeout: Duration::from_secs(DEFAULT_TIMEOUT_SECS),
        max_nodes: Some(DEFAULT_MAX_NODES),
        max_route_km: Some(DEFAULT_MAX_ROUTE_KM),
    };
    let state = Arc::new(ServerState::from_config(config).unwrap());
    let origins: Vec<String> = DEFAULT_CORS_ORIGINS.iter().map(|s| s.to_string()).collect();
    let app = create_router(Arc::clone(&state), &origins);

    // Hold the single permit so the queue is completely saturated.
    let _held = state.acquire_graph().await.unwrap();

    let res = app
        .oneshot(
            Request::builder()
                .uri("/api/inspect?lon=-0.14&lat=51.46")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(res.headers().get(header::RETRY_AFTER).unwrap(), "2");
}

#[tokio::test]
async fn test_api_route_inspect_match_gpx_and_r2_parity() {
    let root = repo_root();
    let w5_path = root.join("data/segments4/W5_N50.rd5");
    if !w5_path.exists() {
        eprintln!(
            "Skipping London routing integration test: data/segments4/W5_N50.rd5 not present"
        );
        return;
    }

    let local_app = local_test_router();

    // 1. Route with built-in profile -> verify GeoJSON + route-tools segments array.
    let route_req_body = serde_json::json!({
        "waypoints": [
            {"lat": 51.462414, "lon": -0.143613},
            {"lat": 51.544998, "lon": -0.055296}
        ],
        "profile": "gabis-safe-road",
        "alternativeIdx": 0
    })
    .to_string();

    let res = local_app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/route")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(route_req_body.clone()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let local_geo: serde_json::Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    let local_props = &local_geo["features"][0]["properties"];
    let local_dist: f64 = local_props["track-length"]
        .as_str()
        .unwrap()
        .parse()
        .unwrap();
    assert!(local_dist > 10_000.0 && local_dist < 25_000.0);
    assert!(local_props["segments"].as_array().unwrap().len() > 5);

    // 2. Route with inline custom DSL and quote characters in label (verify JSON escaping).
    let custom_dsl = fs::read_to_string(root.join("profiles/fastbike-lowtraffic.brf")).unwrap();
    let res = local_app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/route")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({
                        "waypoints": [
                            {"lat": 51.462414, "lon": -0.143613},
                            {"lat": 51.500729, "lon": -0.124625}
                        ],
                        "profile": "custom:\"probe\"\\1",
                        "profileDsl": custom_dsl
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let custom_geo: serde_json::Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(custom_geo["type"], "FeatureCollection");

    // 3. Road inspect endpoint.
    let res = local_app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/inspect?lon=-0.143613&lat=51.462414&maxDistanceM=50")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let inspect_json: serde_json::Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert!(inspect_json["highway"].is_string());

    // 4. GPX map-matching endpoint using coordinates from the computed route.
    let coords = local_geo["features"][0]["geometry"]["coordinates"]
        .as_array()
        .unwrap();
    let mut gpx = String::from(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?><gpx version=\"1.1\"><trk><trkseg>",
    );
    for pt in coords.iter().step_by(8) {
        let lon = pt[0].as_f64().unwrap();
        let lat = pt[1].as_f64().unwrap();
        gpx.push_str(&format!("<trkpt lat=\"{lat:.6}\" lon=\"{lon:.6}\"/>"));
    }
    if let Some(last) = coords.last() {
        gpx.push_str(&format!(
            "<trkpt lat=\"{:.6}\" lon=\"{:.6}\"/>",
            last[1].as_f64().unwrap(),
            last[0].as_f64().unwrap()
        ));
    }
    gpx.push_str("</trkseg></trk></gpx>");

    let res = local_app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/match-gpx")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({
                        "gpxXml": gpx,
                        "profile": "gabis-safe-road",
                        "toleranceM": 30.0
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let match_json: serde_json::Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert!(match_json["waypoints"].as_array().unwrap().len() >= 2);
    assert!(match_json["report"]["matchedDistanceM"].as_f64().unwrap() > 10_000.0);

    // 5. Parity through R2SquareSegmentReader serving real W5_N50.rd5 over HTTP Range.
    let mut file_paths = HashMap::new();
    file_paths.insert("W5_N50.rd5".to_string(), w5_path);
    let mock_state = Arc::new(MockRangeState {
        files: HashMap::new(),
        file_paths,
        redirect_segments: Vec::new(),
        requests: AtomicUsize::new(0),
    });
    let base_url = start_mock_range_server(Arc::clone(&mock_state)).await;
    let cache_dir = temp_test_dir("r2_real_route");

    let r2_config = ServerConfig {
        segment_source: SegmentSource::R2 {
            base_url,
            cache_dir: cache_dir.clone(),
            max_cache_bytes: 512 * 1024 * 1024,
        },
        profiles_dir: root.join("profiles"),
        max_concurrency: 2,
        max_queue: 4,
        cell_cache_capacity: 512,
        max_graph_cells: DEFAULT_MAX_GRAPH_CELLS,
        max_graph_descriptions: DEFAULT_MAX_GRAPH_DESCRIPTIONS,
        request_timeout: Duration::from_secs(DEFAULT_TIMEOUT_SECS),
        max_nodes: Some(DEFAULT_MAX_NODES),
        max_route_km: Some(DEFAULT_MAX_ROUTE_KM),
    };
    let r2_state = Arc::new(ServerState::from_config(r2_config).unwrap());
    let origins: Vec<String> = DEFAULT_CORS_ORIGINS.iter().map(|s| s.to_string()).collect();
    let r2_app = create_router(r2_state, &origins);

    let res = r2_app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/route")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(route_req_body))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let r2_geo: serde_json::Value =
        serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(
        r2_geo["features"][0]["properties"]["track-length"],
        local_geo["features"][0]["properties"]["track-length"]
    );
    assert_eq!(
        r2_geo["features"][0]["properties"]["cost"],
        local_geo["features"][0]["properties"]["cost"]
    );

    // Only the touched London 1-degree square(s) should be cached, far smaller than the 133 MB file.
    let cached_bytes: u64 = fs::read_dir(&cache_dir)
        .unwrap()
        .filter_map(|e| e.ok())
        .filter_map(|e| e.metadata().ok())
        .map(|m| m.len())
        .sum();
    assert!(
        cached_bytes > 1_000_000 && cached_bytes < 35_000_000,
        "Expected only touched 1-degree square(s) cached, got {cached_bytes} bytes"
    );

    let _ = fs::remove_dir_all(&cache_dir);
}
