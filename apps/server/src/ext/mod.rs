//! Everything which talks to over the network.

/// Claude API.
mod claude;

/// Rss server.
mod rss;

/// ntfy pushes.
pub(crate) mod ntfy;

/// The service clients and the types they hand back.
pub(crate) mod prelude {
    pub(crate) use super::claude::{Claude, output::Analysis, response::Usage, search::WebSearch};
    pub(crate) use super::rss::{Entry, Feed, Rss};
}
