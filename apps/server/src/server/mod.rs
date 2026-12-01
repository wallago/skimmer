//! Server core.

use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use axum::{Router, http::StatusCode, routing::get, serve};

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

/// Global server routes. With `web`, the web app in that folder answers
/// every other path.
fn routes(state: AppState, web: Option<&Path>) -> Router {
    let mut router = Router::new()
        .merge(briefings::routes())
        .merge(refresh::routes());
    if let Some(dir) = web {
        router = router.merge(web::routes(dir));
    }
    router.route("/health", get(health)).with_state(state)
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
