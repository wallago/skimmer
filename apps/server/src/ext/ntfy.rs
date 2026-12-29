//! ntfy client: says on the phone that the morning's briefings are in, or
//! that the run failed and why.

use std::time::Duration;

use reqwest::Client;
use serde::Serialize;

use crate::{config::prelude::Ntfy, prelude::*};

/// Seconds an ntfy request may take.
const TIMEOUT: Duration = Duration::from_secs(10);

/// One message to the topic.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Push {
    /// Its title.
    title: String,
    /// Its text.
    message: String,
    /// ntfy priority, 1 to 5: 3 is the default, 4 sounds louder and pops up.
    priority: u8,
    /// ntfy tag, shown as an emoji.
    tag: &'static str,
}

impl Push {
    /// The briefings written for `topics` are in. [`None`] if there are none:
    /// a quiet morning sends nothing.
    pub(crate) fn briefed(topics: &[String]) -> Option<Self> {
        let count = topics.len();
        (count > 0).then(|| Self {
            title: format!("{count} new briefing{}", if count == 1 { "" } else { "s" }),
            message: topics.join(", "),
            priority: 3,
            tag: "newspaper",
        })
    }

    /// The run stopped on `error`.
    pub(crate) fn failed(error: &Error) -> Self {
        Self {
            title: "Skimmer run failed".to_owned(),
            message: error.to_string(),
            priority: 4,
            tag: "rotating_light",
        }
    }
}

/// What ntfy's JSON publishing takes.
#[derive(Debug, Serialize)]
struct Publish<'a> {
    /// Topic it goes to.
    topic: &'a str,
    /// Its title.
    title: &'a str,
    /// Its text.
    message: &'a str,
    /// How loudly it arrives.
    priority: u8,
    /// Emoji tags.
    tags: [&'a str; 1],
    /// Page opened on a tap.
    #[serde(skip_serializing_if = "Option::is_none")]
    click: Option<&'a str>,
}

/// Publishes `push` to the topic `config` names. Never fails the run: a send
/// that fails is logged.
pub(crate) async fn send(config: &Ntfy, push: &Push) {
    match try_send(config, push).await {
        Ok(()) => tracing::info!("Sent to ntfy: {}", push.title),
        Err(error) => tracing::warn!("Could not send to ntfy: {error}"),
    }
}

/// Publishes `push`, handing back why it could not.
async fn try_send(config: &Ntfy, push: &Push) -> Result<()> {
    let body = Publish {
        topic: &config.topic,
        title: &push.title,
        message: &push.message,
        priority: push.priority,
        tags: [push.tag],
        click: config.click.as_deref(),
    };
    let mut request = Client::builder()
        .timeout(TIMEOUT)
        .build()?
        .post(config.url.trim_end_matches('/'))
        .json(&body);
    if !config.token.is_empty() {
        request = request.bearer_auth(&config.token);
    }
    request.send().await?.error_for_status()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use pretty_assertions::assert_eq;
    use serde_json::json;
    use wiremock::{
        Mock, MockServer, ResponseTemplate,
        matchers::{body_json, header, method, path},
    };

    use super::*;

    /// A config for the ntfy at `url`, with `extra` TOML lines.
    fn config(url: &str, extra: &str) -> Ntfy {
        toml::from_str(&format!("url = \"{url}\"\ntopic = \"skimmer\"\n{extra}")).unwrap()
    }

    #[test]
    fn a_quiet_morning_sends_nothing() {
        assert_eq!(Push::briefed(&[]), None);
    }

    #[test]
    fn briefed_names_the_topics() {
        let push = Push::briefed(&["ai".to_owned(), "rust".to_owned()]).unwrap();
        assert_eq!(push.title, "2 new briefings");
        assert_eq!(push.message, "ai, rust");
        assert_eq!(push.priority, 3);
        let push = Push::briefed(&["rust".to_owned()]).unwrap();
        assert_eq!(push.title, "1 new briefing");
    }

    #[test]
    fn failed_says_why_louder() {
        let push = Push::failed(&Error::AnthropicApi("401 invalid x-api-key".to_owned()));
        assert_eq!(push.title, "Skimmer run failed");
        assert_eq!(push.message, "Anthropic API error: `401 invalid x-api-key`");
        assert_eq!(push.priority, 4);
    }

    #[tokio::test]
    async fn publishes_json_with_the_token() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/"))
            .and(header("authorization", "Bearer tk_test"))
            .and(body_json(json!({
                "topic": "skimmer",
                "title": "1 new briefing",
                "message": "rust",
                "priority": 3,
                "tags": ["newspaper"],
                "click": "https://skimmer.example",
            })))
            .respond_with(ResponseTemplate::new(200))
            .expect(1)
            .mount(&server)
            .await;
        let config = config(
            &format!("{}/", server.uri()),
            "token = \"tk_test\"\nclick = \"https://skimmer.example\"",
        );
        let push = Push::briefed(&["rust".to_owned()]).unwrap();
        try_send(&config, &push).await.unwrap();
    }

    #[tokio::test]
    async fn sends_without_a_token_or_click() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(body_json(json!({
                "topic": "skimmer",
                "title": "Skimmer run failed",
                "message": "Miniflux API error: `down`",
                "priority": 4,
                "tags": ["rotating_light"],
            })))
            .respond_with(ResponseTemplate::new(200))
            .expect(1)
            .mount(&server)
            .await;
        let push = Push::failed(&Error::MinifluxApi("down".to_owned()));
        try_send(&config(&server.uri(), ""), &push).await.unwrap();
    }

    #[tokio::test]
    async fn a_refused_send_is_an_error() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .respond_with(ResponseTemplate::new(403))
            .mount(&server)
            .await;
        let push = Push::failed(&Error::StatePath);
        assert!(try_send(&config(&server.uri(), ""), &push).await.is_err());
        // Logged, not raised.
        send(&config(&server.uri(), ""), &push).await;
    }
}
