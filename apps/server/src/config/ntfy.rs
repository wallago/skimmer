//! ntfy push settings.

use std::path::PathBuf;

use serde::Deserialize;

use crate::prelude::*;

/// The `[ntfy]` table: where to say that the morning's briefings are in, or
/// that the run failed.
#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Ntfy {
    /// The ntfy server, such as `https://ntfy.sh`.
    pub(crate) url: String,
    /// Topic the messages are published to.
    pub(crate) topic: String,
    /// Access token (`tk_…`) allowed to write to the topic. Optional, and
    /// replaced by `token_file` when that is set; without either, messages go
    /// out without one.
    #[serde(default)]
    pub(crate) token: String,
    /// File holding the token, e.g. a sops-nix secret path.
    token_file: Option<PathBuf>,
    /// Page opened when a message is tapped, such as the web app's URL.
    pub(crate) click: Option<String>,
}

impl Ntfy {
    /// Replaces `token` with the contents of `token_file`, if set.
    ///
    /// # Errors
    ///
    /// Returns an error if the file cannot be read or is empty.
    pub(super) fn resolve(&mut self) -> Result<()> {
        if let Some(path) = self.token_file.take() {
            self.token = read_secret(&path)?;
            if self.token.is_empty() {
                return Err(Error::Config(format!(
                    "{}: empty ntfy token",
                    path.display()
                )));
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn needs_only_a_url_and_a_topic() {
        let mut ntfy: Ntfy =
            toml::from_str("url = \"https://ntfy.sh\"\ntopic = \"skimmer\"").unwrap();
        ntfy.resolve().unwrap();
        assert_eq!(ntfy.token, "");
        assert_eq!(ntfy.click, None);
    }

    #[test]
    fn reads_the_token_file() {
        let mut ntfy: Ntfy = toml::from_str(&format!(
            "url = \"https://ntfy.sh\"\ntopic = \"skimmer\"\ntoken_file = \"{}/tests/fixtures/secret\"",
            env!("CARGO_MANIFEST_DIR")
        ))
        .unwrap();
        ntfy.resolve().unwrap();
        assert_eq!(ntfy.token, "sk-file-key");
    }

    #[test]
    fn a_missing_token_file_is_an_error() {
        let mut ntfy: Ntfy = toml::from_str(
            "url = \"https://ntfy.sh\"\ntopic = \"skimmer\"\ntoken_file = \"/nonexistent/ntfy\"",
        )
        .unwrap();
        assert!(ntfy.resolve().is_err());
    }

    #[test]
    fn rejects_unknown_keys() {
        assert!(toml::from_str::<Ntfy>("url = \"u\"\ntopic = \"t\"\npriority = 5").is_err());
    }
}
