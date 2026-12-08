//! Server core.

use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use axum::{
    Router,
    http::{HeaderValue, Method, StatusCode, header},
    routing::get,
    serve,
};
use tower_http::cors::CorsLayer;

use crate::{app::store::Store, config::Config, prelude::*};

/// `/api/days` and `/api/briefings`.
mod briefings;
/// `/api/refresh`.
mod refresh;
/// The web app at `/`.
mod web;

/// State shared by every route.
#[derive(Clone)]
pub(crate) struct AppState {
    /// The database. The lock makes requests touch it one at a time.
    store: Arc<Mutex<Store>>,
    /// What a refresh runs with: the same as the daily run.
    args: Arc<Args>,
    /// The config a refresh runs with.
    config: Arc<Config>,
    /// How the last refresh started here ended.
    last: refresh::Last,
}

impl AppState {
    /// Wraps an open store, and what a refresh runs with.
    pub(crate) fn new(store: Store, args: Args, config: Config) -> Self {
        Self {
            store: Arc::new(Mutex::new(store)),
            args: Arc::new(args),
            config: Arc::new(config),
            last: refresh::Last::default(),
        }
    }

    /// Locks the store.
    fn store(&self) -> MutexGuard<'_, Store> {
        // Each change is one statement, so a panic can't leave one half done.
        self.store.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// Liveness probe: answers as long as the server is up.
async fn health() -> StatusCode {
    StatusCode::OK
}

/// Origins of the Tauri app's page: `tauri://localhost` on Linux and macOS,
/// `http://tauri.localhost` on Android and Windows (`https` with
/// `useHttpsScheme`). The browser build is served from here: same origin.
const APP_ORIGINS: [&str; 3] = [
    "tauri://localhost",
    "http://tauri.localhost",
    "https://tauri.localhost",
];

/// Lets the Tauri app call the API from its own origin.
fn cors() -> CorsLayer {
    CorsLayer::new()
        .allow_origin(APP_ORIGINS.map(HeaderValue::from_static))
        .allow_methods([Method::GET, Method::POST, Method::PUT])
        .allow_headers([header::CONTENT_TYPE])
}

/// Global server routes. With `web`, the web app in that folder answers
/// every other path.
fn routes(state: AppState, web: Option<&Path>) -> Router {
    let mut router = Router::new()
        .merge(briefings::routes())
        .merge(refresh::routes());
    if let Some(dir) = web {
        router = router.merge(web::routes(dir));
    }
    router
        .route("/health", get(health))
        .layer(cors())
        .with_state(state)
}

/// Start web services.
///
/// # Errors
///
/// Returns an [`Error`] if the database cannot be opened or the address
/// cannot be bound.
pub async fn start(args: &Args, config: &Config) -> Result<()> {
    let state = AppState::new(
        Store::open(config.database.clone())?,
        args.clone(),
        config.clone(),
    );
    let (address, port) = (&config.server.address, config.server.port);
    let listener = tokio::net::TcpListener::bind(format!("{address}:{port}")).await?;
    tracing::info!("Server running on {}", listener.local_addr()?);
    let web = config.web.dir.as_deref();
    Ok(serve(listener, routes(state, web)).await?)
}

#[cfg(test)]
mod tests {
    use axum::{body::Body, http::Request};
    use chrono::NaiveDate;
    use tower::ServiceExt;

    use super::*;

    /// A CORS preflight for `PUT /api/briefings/1/status` from `origin`.
    async fn preflight(origin: &str) -> axum::response::Response {
        let day = NaiveDate::from_ymd_opt(2026, 11, 23).unwrap();
        let app = routes(
            AppState::new(Store::sample(day), Args::default(), Config::default()),
            None,
        );
        let request = Request::options("/api/briefings/1/status")
            .header(header::ORIGIN, origin)
            .header(header::ACCESS_CONTROL_REQUEST_METHOD, "PUT")
            .header(header::ACCESS_CONTROL_REQUEST_HEADERS, "content-type")
            .body(Body::empty())
            .unwrap();
        app.oneshot(request).await.unwrap()
    }

    #[tokio::test]
    async fn lets_the_tauri_app_call_the_api() {
        for origin in APP_ORIGINS {
            let response = preflight(origin).await;
            assert_eq!(response.status(), StatusCode::OK, "{origin}");
            assert_eq!(
                response.headers()[header::ACCESS_CONTROL_ALLOW_ORIGIN],
                origin,
                "{origin}"
            );
        }
    }

    #[tokio::test]
    async fn other_sites_get_no_cors_headers() {
        let response = preflight("https://example.com").await;
        assert!(
            !response
                .headers()
                .contains_key(header::ACCESS_CONTROL_ALLOW_ORIGIN)
        );
    }
}
