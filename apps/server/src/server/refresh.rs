//! `/api/refresh`: brief every topic now, as the daily run does, and see
//! whether a run is going and how the last one started here ended.

use std::sync::{Arc, Mutex, PoisonError};

use axum::{Json, Router, extract::State, http::StatusCode, routing::get};
use chrono::Utc;
use serde::Serialize;

use super::{
    AppState,
    briefings::{ApiError, ApiResult},
};
use crate::app::{App, lock::RunLock};

/// The routes, under `/api`.
pub(super) fn routes() -> Router<AppState> {
    Router::new().route("/api/refresh", get(status).post(start))
}

/// What `/api/refresh` answers.
#[derive(Clone, Debug, Default, Serialize)]
pub(crate) struct Refresh {
    /// A run is going: one started here, or the daily one.
    running: bool,
    /// When the last run started here ended, RFC 3339. [`None`] if none has.
    finished_at: Option<String>,
    /// Why that run failed, [`None`] if it worked.
    error: Option<String>,
}

/// The last run started here, shared by every request.
pub(crate) type Last = Arc<Mutex<Refresh>>;

/// `GET /api/refresh`: whether a run is going, and how the last one ended.
async fn status(State(state): State<AppState>) -> ApiResult<Refresh> {
    let running = RunLock::try_take(state.config.database.clone())?.is_none();
    let last = state.last.lock().unwrap_or_else(PoisonError::into_inner);
    Ok(Json(Refresh {
        running,
        ..last.clone()
    }))
}

/// `POST /api/refresh`: starts a run in the background and answers 202, or
/// 409 while another run is going.
async fn start(State(state): State<AppState>) -> Result<(StatusCode, Json<Refresh>), ApiError> {
    let Some(lock) = RunLock::try_take(state.config.database.clone())? else {
        return Err(ApiError(
            StatusCode::CONFLICT,
            "a run is already going".to_owned(),
        ));
    };
    let (args, config, last) = (
        Arc::clone(&state.args),
        Arc::clone(&state.config),
        Arc::clone(&state.last),
    );
    let handle = tokio::runtime::Handle::current();
    // The run's futures hold the database connection across awaits, so they
    // aren't `Send`: drive them on a blocking thread instead of spawning them.
    tokio::task::spawn_blocking(move || {
        let outcome = handle.block_on(async {
            let mut app = App::new(&args, (*config).clone()).await?;
            app.run().await
        });
        let error = outcome.err().map(|error| {
            tracing::error!("Refresh failed: {error}");
            error.to_string()
        });
        *last.lock().unwrap_or_else(PoisonError::into_inner) = Refresh {
            running: false,
            finished_at: Some(Utc::now().to_rfc3339()),
            error,
        };
        // Released only once the outcome is recorded, so a poll that sees the
        // run over also sees how it ended.
        drop(lock);
    });
    Ok((
        StatusCode::ACCEPTED,
        Json(Refresh {
            running: true,
            ..Refresh::default()
        }),
    ))
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use axum::{
        body::{Body, to_bytes},
        http::Request,
    };
    use chrono::NaiveDate;
    use pretty_assertions::assert_eq;
    use serde_json::Value;
    use tower::ServiceExt;

    use super::*;
    use crate::{app::store::Store, prelude::*, server::routes};

    /// The app over a sample store, its run lock at `name` in a temp folder,
    /// and Miniflux at a port nothing listens on.
    fn app(name: &str) -> (Router, PathBuf) {
        let database = std::env::temp_dir()
            .join(format!("skimmer-test-{}", std::process::id()))
            .join(format!("{name}.db"));
        let config: Config = toml::from_str(&format!(
            "database = {database:?}\n[miniflux]\nurl = \"http://127.0.0.1:9\"\nusername = \"u\"\n"
        ))
        .unwrap();
        let day = NaiveDate::from_ymd_opt(2026, 11, 23).unwrap();
        let state = AppState::new(Store::sample(day), Args::default(), config);
        (routes(state, None), database)
    }

    /// Sends `method /api/refresh`, answers the status and the JSON body.
    async fn send(app: Router, method: &str) -> (StatusCode, Value) {
        let request = Request::builder()
            .method(method)
            .uri("/api/refresh")
            .body(Body::empty())
            .unwrap();
        let response = app.oneshot(request).await.unwrap();
        let status = response.status();
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        (status, serde_json::from_slice(&bytes).unwrap())
    }

    #[tokio::test]
    async fn refuses_a_second_run_while_one_is_going() {
        let (app, database) = app("refresh-busy");
        let lock = RunLock::try_take(Some(database)).unwrap();
        assert!(lock.is_some());

        let (status, body) = send(app.clone(), "GET").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["running"], true);

        let (status, body) = send(app.clone(), "POST").await;
        assert_eq!(status, StatusCode::CONFLICT);
        assert_eq!(body["error"], "a run is already going");

        drop(lock);
        let (_, body) = send(app, "GET").await;
        assert_eq!(body["running"], false);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn runs_in_the_background_and_records_how_it_ended() {
        let (app, _) = app("refresh-run");
        let (status, body) = send(app.clone(), "POST").await;
        assert_eq!(status, StatusCode::ACCEPTED);
        assert_eq!(body["running"], true);

        let mut body = Value::Null;
        for _ in 0..100 {
            body = send(app.clone(), "GET").await.1;
            if body["running"] == false {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        assert_eq!(body["running"], false);
        assert!(body["finished_at"].is_string());
        // Nothing answers at the Miniflux URL, so the run fails.
        assert!(body["error"].as_str().unwrap().contains("Reqwest"));
    }
}
