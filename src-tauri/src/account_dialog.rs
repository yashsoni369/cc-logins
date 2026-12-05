//! Keeping Claude Code from stopping running sessions when the login changes.
//!
//! Since Claude Code 2.1.333 a running session stops with "This session
//! belongs to another account" when the active login changes, which is what
//! every switch here does. 2.1.337 added `CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG`
//! to turn that dialog off. Claude Code reads environment variables from the
//! `env` block of the user's `settings.json`, so with the setting on (the
//! default) this module makes sure that file has
//! `env.CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG = "1"`.
//!
//! The rules, because the file belongs to the user and to Claude Code:
//!
//! - Merge, never overwrite: every other key, every other `env` entry, the key
//!   order, the line endings, the indent, the trailing newline and a BOM
//!   survive. Other whitespace inside the file may be normalised.
//! - A value the user already set (anything but `"1"`) is an explicit choice
//!   and is never changed or removed.
//! - A file that is not valid JSON is never touched.
//! - Turning the setting off removes only what this module added, found
//!   through a ledger kept in the app's own data directory.
//! - The file's contents are never logged: `env` can hold secrets.
//!
//! [`plan_enable`] and [`plan_disable`] are pure (text in, plan out); the file
//! handling lives in [`apply`].
//!
//! Only the default config folder (`CLAUDE_CONFIG_DIR` or `~/.claude`) is
//! handled. Project settings files are no use: Claude Code ignores this key
//! there.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

/// The environment variable Claude Code 2.1.337 and later read to skip the
/// "session belongs to another account" dialog.
pub const ENV_KEY: &str = "CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG";

/// First Claude Code release that knows [`ENV_KEY`]. Older ones ignore it.
pub const MIN_VERSION: (u64, u64, u64) = (2, 1, 337);

/// The ledger's file name inside the app data directory.
pub const LEDGER_FILE: &str = "account-dialog.json";

/// How long to wait for our own lock before reporting `busy`.
const LOCK_TIMEOUT: Duration = Duration::from_secs(3);

/// How many times to re-plan when `settings.json` changes under us.
const MAX_TRIES: u8 = 3;

// ---------------------------------------------------------------------------
// Pure core
// ---------------------------------------------------------------------------

/// What `settings.json` looks like with respect to [`ENV_KEY`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum State {
    /// Our key is there with the value `"1"`.
    Applied,
    /// The user set the key to something else. Left alone.
    UserValue(String),
    /// The file cannot be edited safely; the reason never quotes the file.
    Invalid(String),
    /// The setting is off, or there is nothing of ours to remove.
    Off,
}

/// What this module added, so that turning the setting off removes exactly
/// that and nothing else.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Added {
    /// `settings.json` did not exist and was created by us.
    pub created_file: bool,
    /// The `env` object did not exist and was created by us.
    pub created_env: bool,
}

/// The outcome of planning, before anything is written.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Plan {
    /// Nothing to write.
    Unchanged(State),
    /// Replace the file with `text`. `record` is what was added (enabling) or
    /// the ledger entry that is being undone (disabling).
    Write { text: String, record: Added },
    /// The file must not be touched.
    Skip(State),
}

/// How the file was laid out, so that it can be written back the same way.
struct Layout {
    bom: bool,
    crlf: bool,
    trailing_newline: bool,
    indent: String,
}

impl Default for Layout {
    /// The layout of a file we create.
    fn default() -> Self {
        Self {
            bom: false,
            crlf: false,
            trailing_newline: true,
            indent: "  ".to_string(),
        }
    }
}

impl Layout {
    /// Split `raw` into its layout and its JSON text (without a BOM).
    fn split(raw: &str) -> (Self, &str) {
        let (bom, body) = match raw.strip_prefix('\u{feff}') {
            Some(rest) => (true, rest),
            None => (false, raw),
        };
        // The first indented line shows the unit; two spaces when there is none.
        let indent = body
            .lines()
            .find_map(|line| {
                let indent: String = line
                    .chars()
                    .take_while(|c| *c == ' ' || *c == '\t')
                    .collect();
                (!indent.is_empty() && !line.trim().is_empty()).then_some(indent)
            })
            .unwrap_or_else(|| "  ".to_string());
        let layout = Self {
            bom,
            crlf: body.contains("\r\n"),
            trailing_newline: body.ends_with('\n'),
            indent,
        };
        (layout, body)
    }

    /// Serialise `root` in this layout.
    fn render(&self, root: Map<String, Value>) -> Result<String, String> {
        let mut out = Vec::new();
        let formatter = serde_json::ser::PrettyFormatter::with_indent(self.indent.as_bytes());
        let mut serializer = serde_json::Serializer::with_formatter(&mut out, formatter);
        Value::Object(root)
            .serialize(&mut serializer)
            .map_err(|error| error.to_string())?;
        let mut text = String::from_utf8(out).map_err(|error| error.to_string())?;
        if self.trailing_newline {
            text.push('\n');
        }
        if self.crlf {
            text = text.replace('\n', "\r\n");
        }
        if self.bom {
            text.insert(0, '\u{feff}');
        }
        Ok(text)
    }
}

/// Parse `body` as a JSON object, or say why not (without quoting it).
fn parse_object(body: &str) -> Result<Map<String, Value>, String> {
    if body.trim().is_empty() {
        return Err("the file is empty".to_string());
    }
    match serde_json::from_str::<Value>(body) {
        Ok(Value::Object(map)) => Ok(map),
        Ok(_) => Err("the top level is not an object".to_string()),
        Err(error) => Err(format!("not valid JSON ({error})")),
    }
}

/// A user's value for our key, as short text.
fn describe(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        other => other.to_string(),
    }
}

/// Plan making sure `env.CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG` is `"1"`.
///
/// `existing` is the current text of `settings.json`, or `None` when the file
/// does not exist.
pub fn plan_enable(existing: Option<&str>) -> Plan {
    let (layout, mut root, created_file) = match existing {
        None => (Layout::default(), Map::new(), true),
        Some(raw) => {
            let (layout, body) = Layout::split(raw);
            match parse_object(body) {
                Ok(root) => (layout, root, false),
                Err(reason) => return Plan::Skip(State::Invalid(reason)),
            }
        }
    };
    let created_env = !root.contains_key("env");
    if created_env {
        root.insert("env".to_string(), Value::Object(Map::new()));
    }
    let Some(Value::Object(env)) = root.get_mut("env") else {
        return Plan::Skip(State::Invalid("\"env\" is not an object".to_string()));
    };
    match env.get(ENV_KEY) {
        Some(Value::String(value)) if value.as_str() == "1" => {
            return Plan::Unchanged(State::Applied)
        }
        Some(other) => return Plan::Unchanged(State::UserValue(describe(other))),
        None => {}
    }
    env.insert(ENV_KEY.to_string(), Value::String("1".to_string()));
    match layout.render(root) {
        Ok(text) => Plan::Write {
            text,
            record: Added {
                created_file,
                created_env,
            },
        },
        Err(reason) => Plan::Skip(State::Invalid(reason)),
    }
}

/// Plan undoing [`plan_enable`] for a file that the ledger says we added to.
///
/// Removes the key only while its value is still exactly `"1"`, and the `env`
/// object only when we created it and it is now empty. The file itself is
/// never deleted: one we created becomes `{}`.
pub fn plan_disable(existing: Option<&str>, added: &Added) -> Plan {
    let Some(raw) = existing else {
        return Plan::Unchanged(State::Off);
    };
    let (layout, body) = Layout::split(raw);
    let mut root = match parse_object(body) {
        Ok(root) => root,
        Err(reason) => return Plan::Skip(State::Invalid(reason)),
    };
    let ours = matches!(
        root.get("env").and_then(|env| env.get(ENV_KEY)),
        Some(Value::String(value)) if value.as_str() == "1"
    );
    if !ours {
        return Plan::Unchanged(State::Off);
    }
    let mut env_is_empty = false;
    if let Some(Value::Object(env)) = root.get_mut("env") {
        env.shift_remove(ENV_KEY);
        env_is_empty = env.is_empty();
    }
    if added.created_env && env_is_empty {
        root.shift_remove("env");
    }
    match layout.render(root) {
        Ok(text) => Plan::Write {
            text,
            record: *added,
        },
        Err(reason) => Plan::Skip(State::Invalid(reason)),
    }
}

// ---------------------------------------------------------------------------
// What the UI is told
// ---------------------------------------------------------------------------

/// The state half of [`Status`], as the UI spells it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum StatusState {
    Applied,
    UserValue,
    Invalid,
    Off,
    Busy,
    Error,
}

/// The last outcome of [`apply`], plus what is known about the installed
/// Claude Code. Sent to the Settings screen.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub enabled: bool,
    /// The `settings.json` that was looked at.
    pub path: String,
    pub state: StatusState,
    /// The user's own value, the reason a file was skipped, or an error.
    pub detail: Option<String>,
    /// `major.minor.patch` of the installed Claude Code, when known.
    pub claude_version: Option<String>,
    /// Known to be older than [`MIN_VERSION`]. Unknown is not "too old".
    pub version_too_old: bool,
}

impl Status {
    fn new(enabled: bool, path: &Path, state: StatusState, detail: Option<String>) -> Self {
        Self {
            enabled,
            path: path.display().to_string(),
            state,
            detail,
            claude_version: None,
            version_too_old: false,
        }
    }

    fn from_state(enabled: bool, path: &Path, state: &State) -> Self {
        let (kind, detail) = match state {
            State::Applied => (StatusState::Applied, None),
            State::UserValue(value) => (StatusState::UserValue, Some(value.clone())),
            State::Invalid(reason) => (StatusState::Invalid, Some(reason.clone())),
            State::Off => (StatusState::Off, None),
        };
        Self::new(enabled, path, kind, detail)
    }

    /// Shown until the first [`apply`] of this run has finished.
    pub fn pending(enabled: bool) -> Self {
        Self::new(
            enabled,
            &crate::paths::claude_config_home().join("settings.json"),
            StatusState::Busy,
            Some("still starting".to_string()),
        )
    }

    /// Record the installed Claude Code version and whether it is too old to
    /// know [`ENV_KEY`].
    pub fn with_version(mut self, version: Option<String>) -> Self {
        self.version_too_old = version
            .as_deref()
            .and_then(crate::claude_cli::parse_version)
            .is_some_and(|parsed| parsed < MIN_VERSION);
        self.claude_version = version;
        self
    }
}

/// The last [`Status`] of this run, managed as Tauri state so the Settings
/// screen can ask for it. Empty until the first [`apply`] has finished.
#[derive(Default)]
pub struct LastStatus(std::sync::Mutex<Option<Status>>);

impl LastStatus {
    pub fn get(&self) -> Option<Status> {
        self.0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    pub fn set(&self, status: Status) {
        *self
            .0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(status);
    }
}

// ---------------------------------------------------------------------------
// File handling
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LedgerEntry {
    #[serde(flatten)]
    added: Added,
    added_at: String,
}

/// `settings.json` path -> what we added to it.
type Ledger = BTreeMap<String, LedgerEntry>;

fn load_ledger(path: &Path) -> Ledger {
    match std::fs::read_to_string(path) {
        Ok(text) => serde_json::from_str::<Ledger>(&text).unwrap_or_else(|error| {
            log::warn!(
                "account dialog ledger {} is unreadable ({error}); treating it as empty",
                path.display()
            );
            Ledger::new()
        }),
        Err(_) => Ledger::new(),
    }
}

fn save_ledger(path: &Path, ledger: &Ledger) -> std::io::Result<()> {
    let bytes = serde_json::to_vec_pretty(ledger).map_err(std::io::Error::other)?;
    crate::durable_fs::stage_sibling(path, &bytes, Some(0o600))?.commit()?;
    Ok(())
}

/// The mode for a rewritten `settings.json`: the file's own, else `0600`.
#[cfg(unix)]
fn target_mode(path: &Path) -> Option<u32> {
    use std::os::unix::fs::PermissionsExt;
    Some(
        std::fs::metadata(path)
            .map(|meta| meta.permissions().mode() & 0o777)
            .unwrap_or(0o600),
    )
}

#[cfg(not(unix))]
fn target_mode(_path: &Path) -> Option<u32> {
    None
}

/// The file to edit. A symlinked `settings.json` (dotfile setups) is edited
/// through the link, never replaced by it.
fn resolve_target(path: &Path) -> Result<PathBuf, String> {
    match std::fs::symlink_metadata(path) {
        Ok(meta) if meta.file_type().is_symlink() => std::fs::canonicalize(path)
            .map_err(|error| format!("settings.json is a link that cannot be followed ({error})")),
        _ => Ok(path.to_path_buf()),
    }
}

fn write_settings(target: &Path, text: &str) -> std::io::Result<()> {
    crate::durable_fs::stage_sibling(target, text.as_bytes(), target_mode(target))?.commit()?;
    Ok(())
}

/// Make `<claude config home>/settings.json` match the setting.
///
/// `ledger_path` is `<app data dir>/account-dialog.json`; the lock that
/// serialises our own runs sits next to it. Never panics and never leaves a
/// half-written file: the new text is staged beside the target and renamed
/// into place.
pub fn apply(enabled: bool, ledger_path: &Path) -> Status {
    let settings = crate::paths::claude_config_home().join("settings.json");
    apply_at(enabled, &settings, ledger_path)
}

fn apply_at(enabled: bool, settings_path: &Path, ledger_path: &Path) -> Status {
    let target = match resolve_target(settings_path) {
        Ok(target) => target,
        Err(detail) => {
            log::warn!(
                "account dialog: {} was not changed: {detail}",
                settings_path.display()
            );
            return Status::new(enabled, settings_path, StatusState::Error, Some(detail));
        }
    };
    let lock_path = ledger_path.with_extension("lock");
    let _lock = match crate::locking::acquire_or_err(&lock_path, LOCK_TIMEOUT) {
        Ok(lock) => lock,
        Err(error) => {
            log::warn!("account dialog: could not take the lock: {error}");
            let state = match error {
                crate::locking::LockingError::Timeout { .. } => StatusState::Busy,
                crate::locking::LockingError::Io { .. } => StatusState::Error,
            };
            return Status::new(enabled, &target, state, Some(error.to_string()));
        }
    };
    let status = (0..MAX_TRIES)
        .find_map(|_| attempt(enabled, &target, ledger_path))
        .unwrap_or_else(|| {
            Status::new(
                enabled,
                &target,
                StatusState::Busy,
                Some("settings.json kept changing; try again".to_string()),
            )
        });
    match status.state {
        StatusState::Invalid | StatusState::Error | StatusState::Busy => log::warn!(
            "account dialog: {} was not changed ({:?}: {})",
            status.path,
            status.state,
            status.detail.as_deref().unwrap_or("no detail")
        ),
        _ => log::info!(
            "account dialog: enabled={enabled}, {} is {:?}",
            status.path,
            status.state
        ),
    }
    status
}

/// One read, plan and write. `None` when `settings.json` changed between the
/// read and the write, so the caller plans again from the new text.
fn attempt(enabled: bool, target: &Path, ledger_path: &Path) -> Option<Status> {
    let failed = |detail: String| {
        Some(Status::new(
            enabled,
            target,
            StatusState::Error,
            Some(detail),
        ))
    };
    let key = target.to_string_lossy().into_owned();
    let before = match crate::durable_fs::snapshot(target) {
        Ok(state) => state,
        Err(error) => return failed(format!("could not read settings.json: {error}")),
    };
    let existing = if before.existed {
        match std::str::from_utf8(&before.bytes) {
            Ok(text) => Some(text),
            Err(_) => {
                return Some(Status::from_state(
                    enabled,
                    target,
                    &State::Invalid("the file is not valid UTF-8".to_string()),
                ))
            }
        }
    } else {
        None
    };
    let mut ledger = load_ledger(ledger_path);
    let plan = if enabled {
        plan_enable(existing)
    } else {
        match ledger.get(&key) {
            Some(entry) => plan_disable(existing, &entry.added),
            None => Plan::Unchanged(State::Off),
        }
    };
    let state = match plan {
        Plan::Skip(state) => state,
        Plan::Unchanged(state) => {
            if !enabled && ledger.remove(&key).is_some() {
                if let Err(error) = save_ledger(ledger_path, &ledger) {
                    log::warn!("account dialog: could not update the ledger: {error}");
                }
            }
            state
        }
        Plan::Write { text, record } => {
            match crate::durable_fs::snapshot(target) {
                Ok(now) if now == before => {}
                Ok(_) => return None,
                Err(error) => return failed(format!("could not read settings.json: {error}")),
            }
            if enabled {
                // The record goes first: a crash in between leaves a record
                // of a key that is not there, which undoes nothing, rather
                // than a key that nothing can undo.
                ledger.insert(
                    key.clone(),
                    LedgerEntry {
                        added: record,
                        added_at: chrono::Utc::now().to_rfc3339(),
                    },
                );
                if let Err(error) = save_ledger(ledger_path, &ledger) {
                    return failed(format!(
                        "could not save the record of what was added: {error}"
                    ));
                }
            }
            if let Err(error) = write_settings(target, &text) {
                if enabled {
                    ledger.remove(&key);
                    if let Err(error) = save_ledger(ledger_path, &ledger) {
                        log::warn!("account dialog: could not update the ledger: {error}");
                    }
                }
                return failed(format!("could not write settings.json: {error}"));
            }
            if !enabled {
                ledger.remove(&key);
                if let Err(error) = save_ledger(ledger_path, &ledger) {
                    log::warn!("account dialog: could not update the ledger: {error}");
                }
            }
            if enabled {
                State::Applied
            } else {
                State::Off
            }
        }
    };
    Some(Status::from_state(enabled, target, &state))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{env_lock, EnvGuard};

    const KEY_LINE: &str = "\"CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG\": \"1\"";

    /// The text of a plan that writes, with what it records.
    fn written(plan: Plan) -> (String, Added) {
        match plan {
            Plan::Write { text, record } => (text, record),
            other => panic!("expected a write, got {other:?}"),
        }
    }

    fn keys(text: &str) -> Vec<String> {
        let value: Value = serde_json::from_str(text.trim_start_matches('\u{feff}')).unwrap();
        value.as_object().unwrap().keys().cloned().collect()
    }

    // -- plan_enable ------------------------------------------------------------

    #[test]
    fn a_missing_file_becomes_just_our_key() {
        let (text, record) = written(plan_enable(None));
        assert_eq!(
            text,
            "{\n  \"env\": {\n    \"CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG\": \"1\"\n  }\n}\n"
        );
        assert_eq!(
            record,
            Added {
                created_file: true,
                created_env: true
            }
        );
    }

    #[test]
    fn a_file_without_env_gets_env_at_the_end() {
        let (text, record) = written(plan_enable(Some(
            "{\n  \"theme\": \"dark\",\n  \"model\": \"opus\"\n}\n",
        )));
        assert_eq!(keys(&text), ["theme", "model", "env"]);
        assert!(text.contains(KEY_LINE));
        assert_eq!(
            record,
            Added {
                created_file: false,
                created_env: true
            }
        );
    }

    #[test]
    fn other_env_entries_stay_and_ours_is_appended() {
        let (text, record) = written(plan_enable(Some(
            "{\n  \"env\": {\n    \"Z_FIRST\": \"z\",\n    \"A_SECOND\": \"a\"\n  },\n  \"theme\": \"dark\"\n}\n",
        )));
        assert_eq!(
            text,
            "{\n  \"env\": {\n    \"Z_FIRST\": \"z\",\n    \"A_SECOND\": \"a\",\n    \"CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG\": \"1\"\n  },\n  \"theme\": \"dark\"\n}\n"
        );
        assert_eq!(
            record,
            Added {
                created_file: false,
                created_env: false
            }
        );
    }

    #[test]
    fn a_value_of_one_needs_no_write() {
        let existing =
            "{\n  \"env\": {\n    \"CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG\": \"1\"\n  }\n}\n";
        assert_eq!(plan_enable(Some(existing)), Plan::Unchanged(State::Applied));
    }

    #[test]
    fn a_users_own_value_is_left_alone() {
        for (raw, shown) in [
            ("\"0\"", "0"),
            ("\"true\"", "true"),
            ("1", "1"),
            ("null", "null"),
        ] {
            let existing = format!("{{\"env\":{{\"{ENV_KEY}\":{raw}}}}}");
            assert_eq!(
                plan_enable(Some(existing.as_str())),
                Plan::Unchanged(State::UserValue(shown.to_string())),
                "{raw}"
            );
        }
    }

    #[test]
    fn text_that_is_not_json_is_skipped() {
        for existing in ["{", "not json", "{\"env\": }", "", "  \n"] {
            assert!(
                matches!(plan_enable(Some(existing)), Plan::Skip(State::Invalid(_))),
                "{existing:?}"
            );
        }
    }

    #[test]
    fn a_top_level_array_is_skipped() {
        assert!(matches!(
            plan_enable(Some("[1, 2]")),
            Plan::Skip(State::Invalid(_))
        ));
    }

    #[test]
    fn an_env_that_is_not_an_object_is_skipped() {
        for existing in ["{\"env\": []}", "{\"env\": \"x\"}", "{\"env\": null}"] {
            assert!(
                matches!(plan_enable(Some(existing)), Plan::Skip(State::Invalid(_))),
                "{existing}"
            );
        }
    }

    #[test]
    fn the_reason_for_skipping_never_quotes_the_file() {
        let Plan::Skip(State::Invalid(reason)) = plan_enable(Some("{\"secret-token\": nope}"))
        else {
            panic!("expected a skip");
        };
        assert!(!reason.contains("secret-token"), "{reason}");
    }

    #[test]
    fn a_crlf_file_stays_crlf_and_only_gains_our_line() {
        let existing = "{\r\n  \"theme\": \"dark\"\r\n}\r\n";
        let (text, _) = written(plan_enable(Some(existing)));
        assert_eq!(
            text,
            "{\r\n  \"theme\": \"dark\",\r\n  \"env\": {\r\n    \"CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG\": \"1\"\r\n  }\r\n}\r\n"
        );
        assert!(!text.replace("\r\n", "").contains('\n'));
    }

    #[test]
    fn a_four_space_indent_is_kept() {
        let (text, _) = written(plan_enable(Some("{\n    \"theme\": \"dark\"\n}\n")));
        assert_eq!(
            text,
            "{\n    \"theme\": \"dark\",\n    \"env\": {\n        \"CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG\": \"1\"\n    }\n}\n"
        );
    }

    #[test]
    fn a_tab_indent_is_kept() {
        let (text, _) = written(plan_enable(Some("{\n\t\"theme\": \"dark\"\n}\n")));
        assert!(
            text.contains("\n\t\"env\": {\n\t\t\"CLAUDE_CODE"),
            "{text:?}"
        );
    }

    #[test]
    fn a_byte_order_mark_is_kept() {
        let (text, _) = written(plan_enable(Some("\u{feff}{\n  \"theme\": \"dark\"\n}\n")));
        assert!(text.starts_with("\u{feff}{"));
        assert_eq!(keys(&text), ["theme", "env"]);
    }

    #[test]
    fn a_missing_trailing_newline_stays_missing() {
        let (text, _) = written(plan_enable(Some("{\n  \"theme\": \"dark\"\n}")));
        assert!(text.ends_with('}'));
        let (text, _) = written(plan_enable(Some("{\n  \"theme\": \"dark\"\n}\n")));
        assert!(text.ends_with("}\n"));
    }

    #[test]
    fn a_compact_file_is_written_with_two_spaces() {
        let (text, _) = written(plan_enable(Some("{\"theme\":\"dark\"}")));
        assert_eq!(
            text,
            "{\n  \"theme\": \"dark\",\n  \"env\": {\n    \"CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG\": \"1\"\n  }\n}"
        );
    }

    #[test]
    fn nested_key_order_survives() {
        let (text, _) = written(plan_enable(Some(
            "{\"zeta\":1,\"permissions\":{\"deny\":[],\"allow\":[\"a\"]},\"alpha\":2}",
        )));
        assert_eq!(keys(&text), ["zeta", "permissions", "alpha", "env"]);
        assert!(text.find("\"deny\"").unwrap() < text.find("\"allow\"").unwrap());
    }

    #[test]
    fn running_twice_changes_nothing_the_second_time() {
        for existing in [
            None,
            Some("{}"),
            Some("{\n  \"theme\": \"dark\"\n}\n"),
            Some("{\r\n  \"env\": {\r\n    \"A\": \"b\"\r\n  }\r\n}\r\n"),
        ] {
            let (first, _) = written(plan_enable(existing));
            assert_eq!(
                plan_enable(Some(first.as_str())),
                Plan::Unchanged(State::Applied),
                "{existing:?}"
            );
        }
    }

    // -- plan_disable -----------------------------------------------------------

    #[test]
    fn disabling_removes_only_our_key_and_keeps_the_rest_in_order() {
        let existing = "{\n  \"env\": {\n    \"Z_FIRST\": \"z\",\n    \"CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG\": \"1\",\n    \"A_LAST\": \"a\"\n  },\n  \"theme\": \"dark\"\n}\n";
        let added = Added {
            created_file: false,
            created_env: false,
        };
        let (text, _) = written(plan_disable(Some(existing), &added));
        assert_eq!(
            text,
            "{\n  \"env\": {\n    \"Z_FIRST\": \"z\",\n    \"A_LAST\": \"a\"\n  },\n  \"theme\": \"dark\"\n}\n"
        );
    }

    #[test]
    fn disabling_after_enabling_gives_the_original_text_back() {
        let original = "{\r\n    \"zeta\": 1,\r\n    \"env\": {\r\n        \"A\": \"b\"\r\n    },\r\n    \"alpha\": [\r\n        1\r\n    ]\r\n}\r\n";
        let (enabled, added) = written(plan_enable(Some(original)));
        let (restored, _) = written(plan_disable(Some(enabled.as_str()), &added));
        assert_eq!(restored, original);
    }

    #[test]
    fn disabling_removes_an_env_we_created_and_it_is_now_empty() {
        let original = "{\n  \"theme\": \"dark\"\n}\n";
        let (enabled, added) = written(plan_enable(Some(original)));
        assert!(added.created_env);
        let (restored, _) = written(plan_disable(Some(enabled.as_str()), &added));
        assert_eq!(restored, original);
    }

    #[test]
    fn disabling_keeps_an_env_the_user_has_filled_since() {
        let added = Added {
            created_file: false,
            created_env: true,
        };
        let existing = "{\"env\":{\"CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG\":\"1\",\"MINE\":\"x\"}}";
        let (text, _) = written(plan_disable(Some(existing), &added));
        assert!(text.contains("\"MINE\""));
        assert!(!text.contains(ENV_KEY));
    }

    #[test]
    fn a_file_we_created_becomes_an_empty_object_not_a_deleted_file() {
        let (enabled, added) = written(plan_enable(None));
        assert!(added.created_file);
        let (text, _) = written(plan_disable(Some(enabled.as_str()), &added));
        assert_eq!(text, "{}\n");
    }

    #[test]
    fn disabling_leaves_a_value_the_user_changed() {
        let added = Added {
            created_file: false,
            created_env: false,
        };
        let existing = "{\"env\":{\"CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG\":\"0\"}}";
        assert_eq!(
            plan_disable(Some(existing), &added),
            Plan::Unchanged(State::Off)
        );
    }

    #[test]
    fn disabling_a_file_without_our_key_or_without_a_file_does_nothing() {
        let added = Added::default();
        assert_eq!(
            plan_disable(Some("{\"theme\":\"dark\"}"), &added),
            Plan::Unchanged(State::Off)
        );
        assert_eq!(plan_disable(None, &added), Plan::Unchanged(State::Off));
    }

    #[test]
    fn disabling_never_touches_a_file_that_is_not_json() {
        assert!(matches!(
            plan_disable(Some("{ nope"), &Added::default()),
            Plan::Skip(State::Invalid(_))
        ));
    }

    // -- the files --------------------------------------------------------------

    struct Dirs {
        _root: tempfile::TempDir,
        settings: PathBuf,
        ledger: PathBuf,
    }

    fn dirs() -> Dirs {
        let root = tempfile::tempdir().unwrap();
        let settings = root.path().join("claude").join("settings.json");
        let ledger = root.path().join("data").join(LEDGER_FILE);
        std::fs::create_dir_all(settings.parent().unwrap()).unwrap();
        std::fs::create_dir_all(ledger.parent().unwrap()).unwrap();
        Dirs {
            _root: root,
            settings,
            ledger,
        }
    }

    fn read(path: &Path) -> String {
        std::fs::read_to_string(path).unwrap()
    }

    #[test]
    fn enabling_creates_the_file_and_records_it() {
        let d = dirs();
        let status = apply_at(true, &d.settings, &d.ledger);
        assert_eq!(status.state, StatusState::Applied);
        assert_eq!(
            read(&d.settings),
            "{\n  \"env\": {\n    \"CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG\": \"1\"\n  }\n}\n"
        );
        let ledger = load_ledger(&d.ledger);
        let entry = ledger
            .get(&d.settings.to_string_lossy().into_owned())
            .unwrap();
        assert!(entry.added.created_file && entry.added.created_env);
        assert!(!entry.added_at.is_empty());
    }

    #[test]
    fn enabling_twice_leaves_the_bytes_identical() {
        let d = dirs();
        std::fs::write(&d.settings, "{\n  \"theme\": \"dark\"\n}\n").unwrap();
        apply_at(true, &d.settings, &d.ledger);
        let first = std::fs::read(&d.settings).unwrap();
        let ledger_first = std::fs::read(&d.ledger).unwrap();
        let status = apply_at(true, &d.settings, &d.ledger);
        assert_eq!(status.state, StatusState::Applied);
        assert_eq!(std::fs::read(&d.settings).unwrap(), first);
        assert_eq!(std::fs::read(&d.ledger).unwrap(), ledger_first);
    }

    #[test]
    fn disabling_gives_back_the_original_bytes_of_a_file_with_other_keys() {
        let d = dirs();
        let original = "{\n  \"theme\": \"dark\",\n  \"env\": {\n    \"A\": \"b\"\n  },\n  \"model\": \"opus\"\n}\n";
        std::fs::write(&d.settings, original).unwrap();
        apply_at(true, &d.settings, &d.ledger);
        assert_ne!(read(&d.settings), original);
        let status = apply_at(false, &d.settings, &d.ledger);
        assert_eq!(status.state, StatusState::Off);
        assert_eq!(read(&d.settings), original);
        assert!(load_ledger(&d.ledger).is_empty());
    }

    #[test]
    fn disabling_without_a_ledger_entry_changes_nothing() {
        let d = dirs();
        let theirs = "{\n  \"env\": {\n    \"CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG\": \"1\"\n  }\n}\n";
        std::fs::write(&d.settings, theirs).unwrap();
        let status = apply_at(false, &d.settings, &d.ledger);
        assert_eq!(status.state, StatusState::Off);
        assert_eq!(read(&d.settings), theirs);
    }

    #[test]
    fn a_value_the_user_already_had_is_not_recorded_or_removed() {
        let d = dirs();
        let theirs = "{\n  \"env\": {\n    \"CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG\": \"1\"\n  }\n}\n";
        std::fs::write(&d.settings, theirs).unwrap();
        let status = apply_at(true, &d.settings, &d.ledger);
        assert_eq!(status.state, StatusState::Applied);
        assert!(load_ledger(&d.ledger).is_empty());
        apply_at(false, &d.settings, &d.ledger);
        assert_eq!(read(&d.settings), theirs);
    }

    #[test]
    fn a_user_value_of_zero_survives_both_directions() {
        let d = dirs();
        let theirs = "{\n  \"env\": {\n    \"CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG\": \"0\"\n  }\n}\n";
        std::fs::write(&d.settings, theirs).unwrap();
        let status = apply_at(true, &d.settings, &d.ledger);
        assert_eq!(status.state, StatusState::UserValue);
        assert_eq!(status.detail.as_deref(), Some("0"));
        assert_eq!(read(&d.settings), theirs);
        apply_at(false, &d.settings, &d.ledger);
        assert_eq!(read(&d.settings), theirs);
    }

    #[test]
    fn invalid_json_is_reported_and_left_byte_for_byte() {
        let d = dirs();
        std::fs::write(&d.settings, "{ \"theme\": ").unwrap();
        let status = apply_at(true, &d.settings, &d.ledger);
        assert_eq!(status.state, StatusState::Invalid);
        assert_eq!(read(&d.settings), "{ \"theme\": ");
        assert!(!d.ledger.exists());
    }

    #[test]
    fn a_user_who_removed_our_key_while_it_is_off_loses_nothing() {
        let d = dirs();
        apply_at(true, &d.settings, &d.ledger);
        std::fs::write(&d.settings, "{\"env\":{\"MINE\":\"x\"}}").unwrap();
        let status = apply_at(false, &d.settings, &d.ledger);
        assert_eq!(status.state, StatusState::Off);
        assert_eq!(read(&d.settings), "{\"env\":{\"MINE\":\"x\"}}");
        assert!(load_ledger(&d.ledger).is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn a_new_file_is_private_and_an_existing_mode_is_kept() {
        use std::os::unix::fs::PermissionsExt;
        let d = dirs();
        apply_at(true, &d.settings, &d.ledger);
        let mode = std::fs::metadata(&d.settings).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);

        let d = dirs();
        std::fs::write(&d.settings, "{}").unwrap();
        std::fs::set_permissions(&d.settings, std::fs::Permissions::from_mode(0o644)).unwrap();
        apply_at(true, &d.settings, &d.ledger);
        let mode = std::fs::metadata(&d.settings).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o644);
    }

    #[cfg(unix)]
    #[test]
    fn a_symlinked_settings_file_is_edited_through_the_link() {
        let d = dirs();
        let real = d.settings.parent().unwrap().join("dotfiles-settings.json");
        std::fs::write(&real, "{\n  \"theme\": \"dark\"\n}\n").unwrap();
        std::os::unix::fs::symlink(&real, &d.settings).unwrap();

        let status = apply_at(true, &d.settings, &d.ledger);

        assert_eq!(status.state, StatusState::Applied);
        assert!(std::fs::symlink_metadata(&d.settings)
            .unwrap()
            .file_type()
            .is_symlink());
        assert!(read(&real).contains(KEY_LINE));
    }

    #[cfg(unix)]
    #[test]
    fn a_broken_symlink_is_reported_not_replaced() {
        let d = dirs();
        let gone = d.settings.parent().unwrap().join("missing.json");
        std::os::unix::fs::symlink(&gone, &d.settings).unwrap();

        let status = apply_at(true, &d.settings, &d.ledger);

        assert_eq!(status.state, StatusState::Error);
        assert!(std::fs::symlink_metadata(&d.settings)
            .unwrap()
            .file_type()
            .is_symlink());
        assert!(!gone.exists());
    }

    #[test]
    fn apply_uses_the_claude_config_dir_and_leaves_no_stage_files() {
        let d = dirs();
        let config = d.settings.parent().unwrap().to_path_buf();
        let _lock = env_lock();
        let _env = EnvGuard::set("CLAUDE_CONFIG_DIR", config.to_str().unwrap());

        let status = apply(true, &d.ledger);

        assert_eq!(status.state, StatusState::Applied);
        assert_eq!(Path::new(&status.path), d.settings.as_path());
        assert!(read(&d.settings).contains(KEY_LINE));
        let leftovers: Vec<String> = std::fs::read_dir(&config)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .filter(|name| name.ends_with(".stage"))
            .collect();
        assert!(leftovers.is_empty(), "{leftovers:?}");
    }

    // -- status -----------------------------------------------------------------

    #[test]
    fn a_version_below_the_minimum_is_too_old_and_an_unknown_one_is_not() {
        let base = Status::new(
            true,
            Path::new("/x/settings.json"),
            StatusState::Applied,
            None,
        );
        assert!(
            base.clone()
                .with_version(Some("2.1.336".to_string()))
                .version_too_old
        );
        assert!(
            !base
                .clone()
                .with_version(Some("2.1.337".to_string()))
                .version_too_old
        );
        let unknown = base.with_version(None);
        assert!(!unknown.version_too_old);
        assert_eq!(unknown.claude_version, None);
    }

    #[test]
    fn the_last_status_is_empty_until_set_and_then_returns_the_latest() {
        let last = LastStatus::default();
        assert_eq!(last.get(), None);
        let first = Status::new(true, Path::new("/a"), StatusState::Applied, None);
        let second = Status::new(false, Path::new("/a"), StatusState::Off, None);
        last.set(first);
        last.set(second.clone());
        assert_eq!(last.get(), Some(second));
    }

    #[test]
    fn the_status_goes_to_the_ui_in_camel_case() {
        let status = Status::new(
            true,
            Path::new("/x/settings.json"),
            StatusState::UserValue,
            Some("0".to_string()),
        )
        .with_version(Some("2.1.336".to_string()));
        let value = serde_json::to_value(&status).unwrap();
        assert_eq!(value["state"], "userValue");
        assert_eq!(value["claudeVersion"], "2.1.336");
        assert_eq!(value["versionTooOld"], true);
        assert_eq!(value["enabled"], true);
        assert_eq!(value["detail"], "0");
    }
}
