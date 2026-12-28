//! Main application.

use std::{collections::HashMap, str::FromStr};

use crate::{
    app::{
        render::Briefing,
        store::{Spend, Store},
        topic::Topic,
    },
    ext::{
        ntfy::{self, Push},
        prelude::{Claude, Entry, Rss, Usage},
    },
    prelude::*,
};

/// Subject topic.
mod topic;

/// One topic's briefing.
mod render;

/// Briefings database.
pub(crate) mod store;

/// One run at a time.
pub(crate) mod lock;

/// Briefs every topic, as the daily run and a refresh from the web app do,
/// and says on ntfy how it went: the topics briefed, or why the run failed.
/// A dry run sends nothing.
///
/// # Errors
///
/// Returns the run's [`Error`]; a failed send is only logged.
pub(crate) async fn brief(args: &Args, config: Config) -> Result<()> {
    let push_to = config.ntfy.clone().filter(|_| !args.dry_run);
    let outcome = match App::new(args, config).await {
        Ok(mut app) => app.run().await,
        Err(error) => Err(error),
    };
    if let Some(push_to) = push_to {
        let push = match &outcome {
            Ok(topics) => Push::briefed(topics),
            Err(error) => Some(Push::failed(error)),
        };
        if let Some(push) = push {
            ntfy::send(&push_to, &push).await;
        }
    }
    outcome.map(|_| ())
}

/// What one web search costs, on top of the tokens its results add.
const SEARCH_USD: f64 = 0.01;

/// Token counts for one call.
struct Tokens {
    /// Tokens billed at the input rate.
    input: u32,
    /// Tokens billed at the output rate.
    output: u32,
}

/// Everything a run needs, wired together once.
pub(crate) struct App {
    /// Feed source.
    rss: Rss,
    /// Summarizer.
    claude: Claude,
    /// Topics to brief on, keyed by name.
    topics: HashMap<String, Topic>,
    /// Where briefings are saved for the web app.
    store: Store,
    /// Dry run to no token cost.
    dry_run: bool,
}

impl App {
    /// Connects to the RSS server and resolves the configured topics.
    pub(crate) async fn new(args: &Args, config: Config) -> Result<Self> {
        let (url_raw, username, password) = config.miniflux.get_all();
        let url = url::Url::from_str(url_raw)?;
        let rss = Rss::new(url, username, password).await?;
        let claude = Claude::new(&config);
        let store = Store::open(config.database)?;
        let topics = Topic::new(&config.topic, args.since, &store, &rss)?;
        Ok(Self {
            rss,
            claude,
            topics,
            store,
            dry_run: args.dry_run,
        })
    }

    /// Briefs every topic, and hands back the names of those it wrote a
    /// briefing for, sorted.
    pub(crate) async fn run(&mut self) -> Result<Vec<String>> {
        let mut briefed: Vec<String> = Vec::new();
        let mut read: Vec<i64> = Vec::new();
        let mut total_usage = Tokens {
            input: 0,
            output: 0,
        };
        for (name, topic) in &self.topics {
            let (prompt, entries, searched) = self.generate_prompt(topic).await?;
            if entries.is_empty() {
                continue;
            }
            // Web results carry negative ids and are not Miniflux entries.
            read.extend(entries.iter().map(|entry| entry.id).filter(|id| *id > 0));
            tracing::info!("\nEntries scanned: {}", entries.len());
            if self.dry_run {
                let tokens = self.claude.count_tokens(&prompt).await?;
                self.claude.calculate_cost(tokens);
            } else {
                let (resp, usage) = self.claude.request_something(&prompt).await?;
                let input = usage.input_tokens + searched.input_tokens;
                let output = usage.output_tokens + searched.output_tokens;
                total_usage.input += input;
                total_usage.output += output;
                let briefing = Briefing::new(topic, &entries, resp);
                let spend = Spend {
                    input_tokens: input,
                    output_tokens: output,
                    cost_usd: self.claude.rates().map(|(in_rate, out_rate)| {
                        (f64::from(input) * in_rate + f64::from(output) * out_rate) / 1e6
                            + f64::from(searched.server_tool_use.web_search_requests) * SEARCH_USD
                    }),
                };
                self.store.add(&briefing, self.claude.get_model(), spend)?;
                self.store.set_last_run(name)?;
                briefed.push(name.clone());
            }
        }
        briefed.sort();
        if !self.dry_run {
            tracing::info!("\nTotal entries scanned: {}", read.len());
            if let Some((in_rate, out_rate)) = self.claude.rates() {
                tracing::info!(
                    "Claude token usage:\n • Input  => {} ({}$)\n • Output => {} ({}$)",
                    total_usage.input,
                    (f64::from(total_usage.input) * in_rate) / 1e6,
                    total_usage.output,
                    (f64::from(total_usage.output) * out_rate) / 1e6,
                );
            } else {
                tracing::info!(
                    "Total token usage:\n • Input  => {}\n • Output => {}",
                    total_usage.input,
                    total_usage.output,
                );
            }
            self.rss.mark_as_read(&read).await?;
        }
        Ok(briefed)
    }

    /// Fetches the topic's entries since its last run, plus what a web
    /// search finds when the topic asks for one, and lays them out for
    /// Claude. Also returns what the search cost.
    async fn generate_prompt(&self, topic: &Topic) -> Result<(String, Vec<Entry>, Usage)> {
        let mut entries: Vec<Entry> = Vec::new();
        for feed in topic.get_feeds().values() {
            entries.extend(
                self.rss
                    .get_entries(feed.id, topic.get_last_run().timestamp())
                    .await?,
            );
        }

        if entries.is_empty() {
            tracing::warn!(
                "Topic {}: no entries since {} in its {} feed(s): {:?}",
                topic.get_name(),
                topic.get_last_run(),
                topic.get_feeds().len(),
                topic.get_feeds().keys().collect::<Vec<_>>(),
            );
        }

        let ask = if topic.get_context().trim().is_empty() {
            topic.get_question().to_owned()
        } else {
            format!(
                "{}\n\nWhat matters to the reader on this topic:\n{}",
                topic.get_question(),
                topic.get_context(),
            )
        };

        let mut searched = Usage::default();
        if let Some(web) = topic.get_web_search() {
            if self.dry_run {
                tracing::info!(
                    "Topic {}: would search the web up to {} time(s), ${:.2} at most",
                    topic.get_name(),
                    web.max_uses,
                    f64::from(web.max_uses) * SEARCH_USD,
                );
            } else {
                let (found, usage) = self
                    .claude
                    .search_web(&ask, topic.get_last_run(), web)
                    .await?;
                tracing::info!(
                    "Topic {}: {} web search(es) found {} page(s)",
                    topic.get_name(),
                    usage.server_tool_use.web_search_requests,
                    found.len(),
                );
                entries.extend(found);
                searched = usage;
            }
        }

        Ok((
            format!(
                "Here are the entries published since {}:\n\n{}\n\n{ask}",
                topic.get_last_run().to_rfc3339(),
                Rss::render_entries(&entries),
            ),
            entries,
            searched,
        ))
    }
}

#[cfg(test)]
mod tests {
    use wiremock::{
        Mock, MockServer, ResponseTemplate,
        matchers::{body_partial_json, method, path},
    };

    use super::*;

    /// A config whose Miniflux answers 500 and whose ntfy is `ntfy`.
    async fn broken_miniflux(ntfy: &MockServer) -> (MockServer, Config) {
        let miniflux = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/v1/feeds"))
            .respond_with(ResponseTemplate::new(500))
            .mount(&miniflux)
            .await;
        let database = std::env::temp_dir()
            .join(format!("skimmer-brief-{}", std::process::id()))
            .join("skimmer.db");
        let (miniflux_url, ntfy_url) = (miniflux.uri(), ntfy.uri());
        let config = toml::from_str(&format!(
            "database = {database:?}\n\
            [miniflux]\nurl = \"{miniflux_url}\"\nusername = \"u\"\npassword = \"p\"\n\
            [ntfy]\nurl = \"{ntfy_url}\"\ntopic = \"skimmer\"\n"
        ))
        .unwrap();
        (miniflux, config)
    }

    #[tokio::test]
    async fn a_failed_run_is_pushed_and_still_fails() {
        let ntfy = MockServer::start().await;
        Mock::given(method("POST"))
            .and(body_partial_json(serde_json::json!({
                "topic": "skimmer",
                "title": "Skimmer run failed",
                "priority": 4,
            })))
            .respond_with(ResponseTemplate::new(200))
            .expect(1)
            .mount(&ntfy)
            .await;
        let (_miniflux, config) = broken_miniflux(&ntfy).await;
        assert!(brief(&Args::default(), config).await.is_err());
    }

    #[tokio::test]
    async fn a_dry_run_pushes_nothing() {
        let ntfy = MockServer::start().await;
        Mock::given(method("POST"))
            .respond_with(ResponseTemplate::new(200))
            .expect(0)
            .mount(&ntfy)
            .await;
        let (_miniflux, config) = broken_miniflux(&ntfy).await;
        let args = Args {
            dry_run: true,
            ..Args::default()
        };
        assert!(brief(&args, config).await.is_err());
    }
}
