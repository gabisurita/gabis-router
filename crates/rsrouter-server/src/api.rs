//! Axum HTTP API handlers matching Gabi's Router frontend contracts.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use axum::extract::{DefaultBodyLimit, Query, State};
use axum::http::{header, HeaderValue, Method, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use tower_http::cors::{AllowOrigin, CorsLayer};
use tower_http::set_header::SetResponseHeaderLayer;

use brouter_rs::dsl::parser::Profile;
use brouter_rs::routing::nogo::parse_nogos;
use brouter_rs::routing::search::{RouteRequest, RoutingOptions};
use brouter_rs::BrouterError;
use route_tools::{
    inspect_nearest_way, parse_gpx_points, to_geojson_with_segments, GpxMatchRequest,
    MapMatchOptions, RouteMatcherExt,
};

use crate::state::{sanitize_profile_label, AcquireError, ServerState, MAX_CUSTOM_PROFILE_BYTES};

pub const ROUTE_MAX_BODY_BYTES: usize = 256 * 1024;
pub const VALIDATE_MAX_BODY_BYTES: usize = 160 * 1024;
pub const GPX_MAX_BODY_BYTES: usize = 4 * 1024 * 1024;
const MAX_WAYPOINTS: usize = 256;
const MAX_NOGOS: usize = 128;
const MAX_GPX_POINTS: usize = 50_000;

pub const DEFAULT_CORS_ORIGINS: &[&str] = &[
    "https://router.surita.dev",
    "http://localhost:3000",
    "https://localhost:3000",
    "https://localhost",
    "capacitor://localhost",
];

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LatLonInput {
    pub lat: f64,
    pub lon: f64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AvoidAreaInput {
    pub lat: f64,
    pub lon: f64,
    pub radius: f64,
    pub weight: Option<f64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiRouteRequest {
    pub waypoints: Vec<LatLonInput>,
    pub profile: String,
    pub profile_dsl: Option<String>,
    pub alternative_idx: Option<usize>,
    pub nogos: Option<Vec<AvoidAreaInput>>,
    pub max_nodes: Option<usize>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiMatchGpxRequest {
    pub gpx_xml: String,
    pub profile: String,
    pub profile_dsl: Option<String>,
    pub tolerance_m: Option<f64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiInspectQuery {
    pub lon: f64,
    pub lat: f64,
    pub max_distance_m: Option<f64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiValidateProfileRequest {
    pub content: String,
}

#[derive(Debug, Serialize)]
struct ErrorBody {
    error: String,
}

#[derive(Debug, Serialize)]
struct HealthBody {
    status: &'static str,
    source: &'static str,
    cached_cells: usize,
}

#[derive(Debug, Serialize)]
struct ValidateProfileResponse {
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

struct CancelOnDrop(Arc<AtomicBool>);

impl Drop for CancelOnDrop {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Relaxed);
    }
}

fn json_error(status: StatusCode, msg: impl Into<String>) -> Response {
    (status, Json(ErrorBody { error: msg.into() })).into_response()
}

fn acquire_error_response(err: AcquireError) -> Response {
    match err {
        AcquireError::Busy => Response::builder()
            .status(StatusCode::SERVICE_UNAVAILABLE)
            .header(header::CONTENT_TYPE, "application/json")
            .header(header::RETRY_AFTER, "2")
            .body(
                serde_json::json!({ "error": "Server is busy, please retry shortly" })
                    .to_string()
                    .into(),
            )
            .unwrap(),
        AcquireError::ShuttingDown => {
            json_error(StatusCode::SERVICE_UNAVAILABLE, "Server is shutting down")
        }
    }
}

fn valid_coord(lon: f64, lat: f64) -> bool {
    lon.is_finite()
        && lat.is_finite()
        && (-180.0..=180.0).contains(&lon)
        && (-90.0..=90.0).contains(&lat)
}

fn haversine_km(lon1: f64, lat1: f64, lon2: f64, lat2: f64) -> f64 {
    const EARTH_RADIUS_KM: f64 = 6371.0088;
    let dlat = (lat2 - lat1).to_radians();
    let dlon = (lon2 - lon1).to_radians();
    let lat1_r = lat1.to_radians();
    let lat2_r = lat2.to_radians();
    let a = (dlat / 2.0).sin().powi(2) + lat1_r.cos() * lat2_r.cos() * (dlon / 2.0).sin().powi(2);
    2.0 * EARTH_RADIUS_KM * a.sqrt().min(1.0).asin()
}

fn total_polyline_km(coords: &[(f64, f64)]) -> f64 {
    coords
        .windows(2)
        .map(|w| haversine_km(w[0].0, w[0].1, w[1].0, w[1].1))
        .sum()
}

fn bbox_diagonal_km(coords: &[(f64, f64)]) -> f64 {
    if coords.is_empty() {
        return 0.0;
    }
    let mut min_lon = f64::INFINITY;
    let mut max_lon = f64::NEG_INFINITY;
    let mut min_lat = f64::INFINITY;
    let mut max_lat = f64::NEG_INFINITY;
    for &(lon, lat) in coords {
        min_lon = min_lon.min(lon);
        max_lon = max_lon.max(lon);
        min_lat = min_lat.min(lat);
        max_lat = max_lat.max(lat);
    }
    haversine_km(min_lon, min_lat, max_lon, max_lat)
}

pub fn build_cors_layer(origins: &[String]) -> CorsLayer {
    let base = CorsLayer::new()
        .allow_methods([Method::GET, Method::POST, Method::OPTIONS])
        .allow_headers([header::CONTENT_TYPE, header::ACCEPT]);

    if origins.iter().any(|o| o.trim() == "*") {
        return base.allow_origin(AllowOrigin::any());
    }

    let values: Vec<HeaderValue> = origins
        .iter()
        .filter_map(|o| HeaderValue::from_str(o.trim()).ok())
        .collect();
    base.allow_origin(values)
}

pub fn create_router(state: Arc<ServerState>, cors_origins: &[String]) -> Router {
    let route_handler = post(handle_route).layer(DefaultBodyLimit::max(ROUTE_MAX_BODY_BYTES));
    let gpx_handler = post(handle_match_gpx).layer(DefaultBodyLimit::max(GPX_MAX_BODY_BYTES));
    let validate_handler =
        post(handle_validate_profile).layer(DefaultBodyLimit::max(VALIDATE_MAX_BODY_BYTES));

    Router::new()
        .route("/health", get(handle_health))
        .route("/api/route", route_handler)
        .route("/api/match-gpx", gpx_handler)
        .route("/api/inspect", get(handle_inspect))
        .route("/api/profile/validate", validate_handler)
        .layer(SetResponseHeaderLayer::if_not_present(
            header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        ))
        .layer(SetResponseHeaderLayer::if_not_present(
            header::CACHE_CONTROL,
            HeaderValue::from_static("no-store"),
        ))
        .layer(build_cors_layer(cors_origins))
        .with_state(state)
}

async fn handle_health(State(state): State<Arc<ServerState>>) -> Json<HealthBody> {
    Json(HealthBody {
        status: "ok",
        source: state.source_kind,
        cached_cells: state.provider.cached_cell_count(),
    })
}

async fn handle_validate_profile(
    State(state): State<Arc<ServerState>>,
    Json(req): Json<ApiValidateProfileRequest>,
) -> Response {
    if req.content.len() > MAX_CUSTOM_PROFILE_BYTES {
        return Json(ValidateProfileResponse {
            ok: false,
            error: Some(format!(
                "Profile exceeds maximum size ({MAX_CUSTOM_PROFILE_BYTES} bytes)"
            )),
        })
        .into_response();
    }

    match Profile::parse("custom", &req.content, &state.lookups) {
        Ok(_) => Json(ValidateProfileResponse {
            ok: true,
            error: None,
        })
        .into_response(),
        Err(e) => Json(ValidateProfileResponse {
            ok: false,
            error: Some(e.to_string()),
        })
        .into_response(),
    }
}

async fn handle_route(
    State(state): State<Arc<ServerState>>,
    Json(req): Json<ApiRouteRequest>,
) -> Response {
    if req.waypoints.len() < 2 {
        return json_error(StatusCode::BAD_REQUEST, "At least 2 waypoints are required");
    }
    if req.waypoints.len() > MAX_WAYPOINTS {
        return json_error(
            StatusCode::BAD_REQUEST,
            format!("Too many waypoints (max {MAX_WAYPOINTS})"),
        );
    }
    let mut coords: Vec<(f64, f64)> = Vec::with_capacity(req.waypoints.len());
    for wp in &req.waypoints {
        if !valid_coord(wp.lon, wp.lat) {
            return json_error(StatusCode::BAD_REQUEST, "Invalid waypoint coordinates");
        }
        coords.push((wp.lon, wp.lat));
    }

    if let Some(max_km) = state.max_route_km {
        let straight_km = total_polyline_km(&coords);
        if straight_km > max_km {
            return json_error(
                StatusCode::BAD_REQUEST,
                format!(
                    "Route straight-line distance ({straight_km:.0} km) exceeds server limit ({max_km:.0} km)"
                ),
            );
        }
    }

    let alt_idx = req.alternative_idx.unwrap_or(0);
    if alt_idx > 3 {
        return json_error(
            StatusCode::BAD_REQUEST,
            "alternativeIdx must be between 0 and 3",
        );
    }

    let nogos = if let Some(ref raw_nogos) = req.nogos {
        if raw_nogos.len() > MAX_NOGOS {
            return json_error(
                StatusCode::BAD_REQUEST,
                format!("Too many avoid areas (max {MAX_NOGOS})"),
            );
        }
        let mut parts = Vec::with_capacity(raw_nogos.len());
        for n in raw_nogos {
            if !valid_coord(n.lon, n.lat)
                || !n.radius.is_finite()
                || n.radius <= 0.0
                || n.radius > 100_000.0
            {
                return json_error(StatusCode::BAD_REQUEST, "Invalid avoid area");
            }
            if let Some(w) = n.weight {
                if !w.is_finite() {
                    return json_error(StatusCode::BAD_REQUEST, "Invalid avoid area weight");
                }
                parts.push(format!("{},{},{},{}", n.lon, n.lat, n.radius, w));
            } else {
                parts.push(format!("{},{},{}", n.lon, n.lat, n.radius));
            }
        }
        parse_nogos(&parts.join("|"))
    } else {
        Vec::new()
    };

    let (profile, is_custom) = match state.resolve_profile(&req.profile, req.profile_dsl.as_deref())
    {
        Ok(p) => p,
        Err(e) => return json_error(StatusCode::BAD_REQUEST, e),
    };

    let max_nodes = match (req.max_nodes, state.max_nodes) {
        (Some(req_max), Some(srv_max)) => Some(req_max.min(srv_max)),
        (Some(req_max), None) => Some(req_max),
        (None, srv_max) => srv_max,
    };

    let mut pooled = match state.acquire_graph().await {
        Ok(g) => g,
        Err(e) => return acquire_error_response(e),
    };

    let cancel_flag = Arc::new(AtomicBool::new(false));
    let _cancel_guard = CancelOnDrop(Arc::clone(&cancel_flag));
    let route_state = Arc::clone(&state);
    let profile_label = sanitize_profile_label(&req.profile);

    let result = tokio::task::spawn_blocking(move || {
        let res = route_state.router.route(RouteRequest {
            graph: pooled.graph_mut(),
            lookups: &route_state.lookups,
            profile: &profile,
            waypoints: &coords,
            options: RoutingOptions {
                alternative_idx: alt_idx,
                nogos: &nogos,
                cancel: Some(cancel_flag.as_ref()),
                max_nodes,
                timeout: Some(route_state.request_timeout),
                ..Default::default()
            },
        });
        if is_custom {
            pooled.prune_custom_profile_costs(Some(profile.content_hash));
        }
        res.map(|route| to_geojson_with_segments(&route, &profile_label))
    })
    .await;

    match result {
        Ok(Ok(geojson)) => Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "application/json")
            .body(geojson.into())
            .unwrap(),
        Ok(Err(BrouterError::Timeout)) => {
            json_error(StatusCode::REQUEST_TIMEOUT, "Routing timed out")
        }
        Ok(Err(BrouterError::Cancelled)) => {
            json_error(StatusCode::REQUEST_TIMEOUT, "Routing cancelled")
        }
        Ok(Err(e)) => json_error(
            StatusCode::UNPROCESSABLE_ENTITY,
            format!("Routing failed: {e}"),
        ),
        Err(e) => {
            tracing::error!(error = %e, "Routing blocking task failed");
            json_error(StatusCode::INTERNAL_SERVER_ERROR, "Internal routing error")
        }
    }
}

async fn handle_match_gpx(
    State(state): State<Arc<ServerState>>,
    Json(req): Json<ApiMatchGpxRequest>,
) -> Response {
    if req.gpx_xml.trim().is_empty() {
        return json_error(StatusCode::BAD_REQUEST, "gpxXml must not be empty");
    }

    let track_points = match parse_gpx_points(&req.gpx_xml) {
        Ok(pts) => pts,
        Err(e) => return json_error(StatusCode::BAD_REQUEST, e),
    };
    if track_points.len() > MAX_GPX_POINTS {
        return json_error(
            StatusCode::BAD_REQUEST,
            format!("GPX track exceeds maximum point count ({MAX_GPX_POINTS})"),
        );
    }
    if let Some(max_km) = state.max_route_km {
        let diag_km = bbox_diagonal_km(&track_points);
        let len_km = total_polyline_km(&track_points);
        if diag_km > max_km || len_km > max_km * 1.5 {
            return json_error(
                StatusCode::BAD_REQUEST,
                format!("GPX track distance exceeds server limit ({max_km:.0} km)"),
            );
        }
    }

    let (profile, is_custom) = match state.resolve_profile(&req.profile, req.profile_dsl.as_deref())
    {
        Ok(p) => p,
        Err(e) => return json_error(StatusCode::BAD_REQUEST, e),
    };

    let tolerance_m = req.tolerance_m.unwrap_or(20.0);
    if !tolerance_m.is_finite() || !(0.0..=5_000.0).contains(&tolerance_m) {
        return json_error(StatusCode::BAD_REQUEST, "Invalid toleranceM");
    }

    let mut pooled = match state.acquire_graph().await {
        Ok(g) => g,
        Err(e) => return acquire_error_response(e),
    };

    let route_state = Arc::clone(&state);
    let profile_label = sanitize_profile_label(&req.profile);

    let result = tokio::task::spawn_blocking(move || {
        let mut options = MapMatchOptions::default();
        if tolerance_m > 0.0 {
            options.deviation_tolerance_m = tolerance_m;
        }
        let matched = route_state
            .router
            .extract_gpx_waypoints_with_report(GpxMatchRequest {
                graph: pooled.graph_mut(),
                lookups: &route_state.lookups,
                profile: &profile,
                gpx_xml: &req.gpx_xml,
                options,
            });
        if is_custom {
            pooled.prune_custom_profile_costs(Some(profile.content_hash));
        }
        let matched = matched?;
        let wps_json: Vec<serde_json::Value> = matched
            .waypoints
            .into_iter()
            .map(|(lon, lat)| serde_json::json!({ "lon": lon, "lat": lat }))
            .collect();
        let route_val: serde_json::Value =
            serde_json::from_str(&to_geojson_with_segments(&matched.route, &profile_label))
                .map_err(|e| format!("Failed to serialize route GeoJSON: {e}"))?;
        Ok::<String, String>(
            serde_json::json!({
                "waypoints": wps_json,
                "route": route_val,
                "report": matched.report,
            })
            .to_string(),
        )
    })
    .await;

    match result {
        Ok(Ok(body)) => Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "application/json")
            .body(body.into())
            .unwrap(),
        Ok(Err(e)) => json_error(
            StatusCode::UNPROCESSABLE_ENTITY,
            format!("Map-matching failed: {e}"),
        ),
        Err(e) => {
            tracing::error!(error = %e, "Map-matching blocking task failed");
            json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Internal map-matching error",
            )
        }
    }
}

async fn handle_inspect(
    State(state): State<Arc<ServerState>>,
    Query(query): Query<ApiInspectQuery>,
) -> Response {
    if !valid_coord(query.lon, query.lat) {
        return json_error(StatusCode::BAD_REQUEST, "Invalid coordinates");
    }
    let max_distance_m = query.max_distance_m.unwrap_or(45.0);
    if !max_distance_m.is_finite() {
        return json_error(StatusCode::BAD_REQUEST, "Invalid maxDistanceM");
    }
    let max_distance_m = max_distance_m.clamp(1.0, 500.0);

    let mut pooled = match state.acquire_graph().await {
        Ok(g) => g,
        Err(e) => return acquire_error_response(e),
    };

    let route_state = Arc::clone(&state);
    let result = tokio::task::spawn_blocking(move || {
        inspect_nearest_way(
            pooled.graph_mut(),
            &route_state.lookups,
            query.lon,
            query.lat,
            max_distance_m,
        )
    })
    .await;

    match result {
        Ok(info) => Json(info).into_response(),
        Err(e) => {
            tracing::error!(error = %e, "Inspect blocking task failed");
            json_error(StatusCode::INTERNAL_SERVER_ERROR, "Internal inspect error")
        }
    }
}
