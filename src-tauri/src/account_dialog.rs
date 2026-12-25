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
//! - The file is edited in place ([`splice`]), never written out again from a
//!   parsed document: every other byte survives, including duplicate members,
//!   number spellings, key order, line endings, indent and a byte order mark.
//!   A file it cannot edit that way (not JSON, `env` that is not an object, a
//!   repeated key) is left alone and reported.
//! - A value the user already set (anything but `"1"`) is an explicit choice
//!   and is never changed or removed.
//! - Turning the setting off removes only what this module added, found
//!   through a ledger kept in the app's own data directory, in every file the
//!   ledger knows (the config folder can change between launches).
//! - Neither the file's contents nor any value from it ever reaches the log
//!   or the status the UI gets.
//!
//! One function, [`reconcile`], does everything. It runs one at a time (a
//! mutex inside this process, a lock file across processes), and reads the
//! saved preference only once it holds both, so a slow start-up run can never
//! put back what a later "off" took away.
//!
//! Writing a file takes five steps, in this order:
//!
//! 1. Read the file (bytes and identity) with the path resolved to its real
//!    location, and plan the edit.
//! 2. Write the new text to a stage file beside it.
//! 3. Look again: same real path, same bytes, same identity? If not, drop the
//!    stage and plan again (three tries, then "busy").
//! 4. Publish: rename over an existing file, or create a missing one only if
//!    nobody else created it meanwhile.
//! 5. Only then update the ledger. A failure after the rename keeps the
//!    ownership (the key is live), and a claim is dropped as soon as the user
//!    has changed or removed the value.
//!
//! Claude Code takes no lock on this file, so a write of its own between 3 and
//! 4 (a few milliseconds) can still be overwritten by 4. It is the one race
//! that cannot be closed from here.
//!
//! Only the default config folder (`CLAUDE_CONFIG_DIR` or `~/.claude`) is
//! enabled. Project settings files are no use: Claude Code ignores this key
//! there.

mod splice;

use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, SystemTime};

use serde::{Deserialize, Serialize};

use splice::{Fault, KeyValue};

/// The environment variable Claude Code 2.1.337 and later read to skip the
/// "session belongs to another account" dialog.
pub const ENV_KEY: &str = "CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG";

/// First Claude Code release that knows [`ENV_KEY`]. Older ones ignore it.
pub const MIN_VERSION: (u64, u64, u64) = (2, 1, 337);

/// The ledger's file name inside the app data directory.
pub const LEDGER_FILE: &str = "account-dialog.json";

/// The event the UI listens to for a new [`Status`].
pub const STATUS_EVENT: &str = "account-dialog-status";

/// How long to wait for our own lock before reporting `busy`.
const LOCK_TIMEOUT: Duration = Duration::from_secs(3);

/// How many times to plan again when `settings.json` changes under us.
const MAX_TRIES: u8 = 3;

/// What a file we have to create contains.
const MISSING_FILE: &str =
    "{\n  \"env\": {\n    \"CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG\": \"1\"\n  }\n}\n";

// What the UI is told when something went wrong: fixed texts, never anything
// from the file.
const READ_FAILED: &str = "couldn't read settings.json";
const WRITE_FAILED: &str = "couldn't write settings.json";
const NOT_CONFIRMED: &str =
    "settings.json was changed, but the change couldn't be confirmed on disk";
const LEDGER_FAILED: &str = "couldn't save the record of what this app changed";
const KEPT_CHANGING: &str = "settings.json kept changing; try again";
const LOCK_BUSY: &str = "another CC Logins operation is still running";
const LOCK_FAILED: &str = "couldn't take the lock for this change";
const LINK_BROKEN: &str = "settings.json is a link that can't be followed";
const PATH_UNSUPPORTED: &str = "the settings folder's name isn't plain text";
const OTHER_FOLDER: &str = "couldn't remove it from another folder yet";

// ---------------------------------------------------------------------------
// What the UI is told
// ---------------------------------------------------------------------------

/// The saved "skip the prompt" setting and the revision of the settings it was
/// read from.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Preference {
    pub enabled: bool,
    pub revision: u64,
}

/// How `settings.json` came out, as the UI spells it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum StatusState {
    /// No result for the current preference yet.
    Pending,
    Applied,
    /// The user set the key to something else. Left alone.
    UserValue,
    /// The file is not valid JSON.
    Invalid,
    /// The file is JSON in a shape this app does not edit.
    Unsupported,
    Off,
    Busy,
    Error,
}

/// Which kind of value of their own the user has set.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum UserValue {
    /// `"0"`: the prompt is explicitly kept.
    Off,
    /// Anything else.
    Other,
}

/// Whether the installed Claude Code's version is known.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum VersionState {
    Pending,
    Known,
    Unknown,
}

/// The installed Claude Code. Kept apart from the file's status: it comes from
/// a child process that can be slow.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeVersion {
    pub state: VersionState,
    /// `major.minor.patch`.
    pub value: Option<String>,
    /// Known to be older than [`MIN_VERSION`]. Unknown is not "too old".
    pub too_old: bool,
}

impl ClaudeVersion {
    pub fn pending() -> Self {
        Self {
            state: VersionState::Pending,
            value: None,
            too_old: false,
        }
    }

    /// From what `claude --version` said (see `claude_cli::detect_version`).
    pub fn from_detected(version: Option<String>) -> Self {
        let parsed = version
            .as_deref()
            .and_then(crate::claude_cli::parse_version);
        match (version, parsed) {
            (Some(value), Some(parsed)) => Self {
                state: VersionState::Known,
                value: Some(value),
                too_old: parsed < MIN_VERSION,
            },
            _ => Self {
                state: VersionState::Unknown,
                value: None,
                too_old: false,
            },
        }
    }
}

/// The outcome of [`reconcile`] plus what is known about Claude Code. Sent to
/// the Settings screen, by command and by event.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    /// The saved preference this result is for ...
    pub enabled: bool,
    /// ... and the settings revision it was read at. A result for an older
    /// revision never replaces one for a newer revision.
    pub preference_revision: u64,
    /// The `settings.json` that was looked at.
    pub path: String,
    pub state: StatusState,
    /// A fixed sentence for `busy` and `error`; never anything from the file.
    pub detail: Option<String>,
    /// With [`StatusState::UserValue`]: what kind of value it is.
    pub user_value: Option<UserValue>,
    /// The preference is off, but something this app added is still there.
    pub removal_pending: bool,
    pub claude_version: ClaudeVersion,
}

/// What one run found or did, before it is tied to a preference.
#[derive(Debug, Clone)]
struct Outcome {
    state: StatusState,
    detail: Option<&'static str>,
    user_value: Option<UserValue>,
    removal_pending: bool,
}

impl Outcome {
    fn of(state: StatusState) -> Self {
        Self {
            state,
            detail: None,
            user_value: None,
            removal_pending: false,
        }
    }

    fn with_detail(state: StatusState, detail: &'static str) -> Self {
        Self {
            detail: Some(detail),
            ..Self::of(state)
        }
    }

    fn user_value(kind: UserValue) -> Self {
        Self {
            user_value: Some(kind),
            ..Self::of(StatusState::UserValue)
        }
    }
}

fn fault_outcome(fault: Fault) -> Outcome {
    match fault {
        Fault::NotJson => Outcome::of(StatusState::Invalid),
        Fault::Unsupported => Outcome::of(StatusState::Unsupported),
    }
}

impl Status {
    fn from_outcome(preference: Preference, path: &Path, outcome: Outcome) -> Self {
        Self {
            enabled: preference.enabled,
            preference_revision: preference.revision,
            path: display_path(path),
            state: outcome.state,
            detail: outcome.detail.map(str::to_string),
            user_value: outcome.user_value,
            removal_pending: outcome.removal_pending,
            claude_version: ClaudeVersion::pending(),
        }
    }

    /// Shown until the first run for this preference has finished.
    pub fn pending(preference: Preference) -> Self {
        Self::from_outcome(
            preference,
            &crate::paths::claude_config_home().join("settings.json"),
            Outcome::of(StatusState::Pending),
        )
    }
}

/// A path for people: Windows' `\\?\` prefix is dropped.
fn display_path(path: &Path) -> String {
    let text = path.display().to_string();
    match text.strip_prefix(r"\\?\") {
        Some(rest) if !rest.starts_with(r"UNC\") => rest.to_string(),
        _ => text.clone(),
    }
}

fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// What this run of the app knows, managed as Tauri state.
#[derive(Default)]
pub struct Shared {
    /// Only one [`reconcile`] at a time in this process.
    serial: Mutex<()>,
    /// The latest file result.
    status: Mutex<Option<Status>>,
    /// The installed Claude Code, set on its own.
    version: Mutex<Option<ClaudeVersion>>,
}

impl Shared {
    /// Keep `status` unless one for a newer preference revision is already
    /// there. `false` when it was dropped.
    fn publish(&self, status: Status) -> bool {
        let mut slot = locked(&self.status);
        if slot
            .as_ref()
            .is_some_and(|current| current.preference_revision > status.preference_revision)
        {
            return false;
        }
        *slot = Some(status);
        true
    }

    /// Record the installed Claude Code. Never touches the file result.
    pub fn set_version(&self, version: ClaudeVersion) {
        *locked(&self.version) = Some(version);
    }

    /// What the Settings screen should show for `current`: the latest result
    /// if it is for this preference, else "pending", plus the version.
    pub fn view(&self, current: Preference) -> Status {
        let stored = locked(&self.status).clone();
        let mut status = match stored {
            Some(status) if status.preference_revision >= current.revision => status,
            _ => Status::pending(current),
        };
        status.claude_version = locked(&self.version)
            .clone()
            .unwrap_or_else(ClaudeVersion::pending);
        status
    }
}

// ---------------------------------------------------------------------------
// Ledger
// ---------------------------------------------------------------------------

/// What this module added to a `settings.json`, so that turning the setting
/// off removes exactly that and nothing else.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Added {
    /// `settings.json` did not exist and was created by us.
    created_file: bool,
    /// The `env` object did not exist and was created by us.
    created_env: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LedgerEntry {
    #[serde(flatten)]
    added: Added,
    added_at: String,
}

/// Real path of a `settings.json` -> what we added to it.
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

/// Drop a claim: the user changed or removed the value, or the file is gone.
fn retire(ledger: &mut Ledger, ledger_path: &Path, key: &str) -> std::io::Result<()> {
    ledger.remove(key);
    save_ledger(ledger_path, ledger)
}

// ---------------------------------------------------------------------------
// Looking at the file
// ---------------------------------------------------------------------------

/// What identifies a file's state besides its bytes.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Ident {
    len: u64,
    modified: Option<SystemTime>,
    #[cfg(unix)]
    inode: (u64, u64),
}

impl Ident {
    fn of(meta: &std::fs::Metadata) -> Self {
        Self {
            len: meta.len(),
            modified: meta.modified().ok(),
            #[cfg(unix)]
            inode: {
                use std::os::unix::fs::MetadataExt;
                (meta.dev(), meta.ino())
            },
        }
    }
}

/// The file as read: bytes and identity, from one open handle.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Snapshot {
    existed: bool,
    bytes: Vec<u8>,
    ident: Option<Ident>,
}

fn snapshot(path: &Path) -> std::io::Result<Snapshot> {
    match std::fs::File::open(path) {
        Ok(mut file) => {
            let ident = Ident::of(&file.metadata()?);
            let mut bytes = Vec::new();
            file.read_to_end(&mut bytes)?;
            Ok(Snapshot {
                existed: true,
                bytes,
                ident: Some(ident),
            })
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Snapshot {
            existed: false,
            bytes: Vec::new(),
            ident: None,
        }),
        Err(error) => Err(error),
    }
}

/// The real, absolute location of `path`: links (a dotfiles setup, an aliased
/// folder) are followed, so every spelling of one file has one identity. For a
/// file that does not exist yet, the nearest existing folder is resolved and
/// the rest is appended.
fn resolve(path: &Path) -> Result<PathBuf, Outcome> {
    // Before the file system is asked: some (macOS) refuse a name that is not
    // text with an error of their own, and a ledger key must be text.
    if path.to_str().is_none() {
        return Err(Outcome::with_detail(
            StatusState::Unsupported,
            PATH_UNSUPPORTED,
        ));
    }
    let real = match std::fs::symlink_metadata(path) {
        Ok(_) => std::fs::canonicalize(path).map_err(|error| {
            log::warn!(
                "account dialog: {} cannot be followed: {error}",
                path.display()
            );
            Outcome::with_detail(StatusState::Error, LINK_BROKEN)
        })?,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => canonical_for_missing(path),
        Err(error) => {
            log::warn!(
                "account dialog: could not look at {}: {error}",
                path.display()
            );
            return Err(Outcome::with_detail(StatusState::Error, READ_FAILED));
        }
    };
    if real.to_str().is_none() {
        return Err(Outcome::with_detail(
            StatusState::Unsupported,
            PATH_UNSUPPORTED,
        ));
    }
    Ok(real)
}

fn canonical_for_missing(path: &Path) -> PathBuf {
    let mut tail: Vec<std::ffi::OsString> = Vec::new();
    let mut base = path.to_path_buf();
    loop {
        if let Ok(real) = std::fs::canonicalize(&base) {
            let mut out = real;
            for part in tail.iter().rev() {
                out.push(part);
            }
            return out;
        }
        let name = base.file_name().map(|name| name.to_os_string());
        let parent = base.parent().map(Path::to_path_buf);
        match (name, parent) {
            (Some(name), Some(parent)) => {
                tail.push(name);
                base = parent;
            }
            _ => break,
        }
    }
    let mut out = base;
    for part in tail.iter().rev() {
        out.push(part);
    }
    out
}

/// The ledger key of a path [`resolve`] returned (it is valid text).
fn key_of(real: &Path) -> String {
    real.to_string_lossy().into_owned()
}

/// The mode for a rewritten `settings.json`: the file's own, else `0600`.
#[cfg(unix)]
fn file_mode(path: &Path, existed: bool) -> Option<u32> {
    use std::os::unix::fs::PermissionsExt;
    if !existed {
        return Some(0o600);
    }
    Some(
        std::fs::metadata(path)
            .map(|meta| meta.permissions().mode() & 0o777)
            .unwrap_or(0o600),
    )
}

#[cfg(not(unix))]
fn file_mode(_path: &Path, _existed: bool) -> Option<u32> {
    None
}

// ---------------------------------------------------------------------------
// Making the file match the preference
// ---------------------------------------------------------------------------

/// Where a test can pause or break a run. The app passes none.
#[derive(Default)]
pub(crate) struct Seams<'a> {
    /// Called before the in-process mutex is taken.
    pub before_lock: Option<&'a dyn Fn()>,
    /// Called after the stage file is written, with the try number.
    pub after_stage: Option<&'a dyn Fn(u8)>,
    pub inject: Option<Inject>,
    pub lock_timeout: Option<Duration>,
}

/// A failure to pretend at the moment of publication.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[cfg_attr(not(test), allow(dead_code))]
pub(crate) enum Inject {
    /// Nothing was published.
    BeforePublish,
    /// The file was replaced, but making that durable failed.
    AfterPublish,
}

/// Make `settings.json` in the default config folder match the saved
/// preference. Never panics and never leaves a half-written file.
///
/// `preference` is called once, after this run has the right to go ahead, so
/// it always sees the latest saved value. `ledger_path` is
/// `<app data dir>/account-dialog.json`; the lock sits next to it. Blocking:
/// call it off the UI thread.
pub fn reconcile(
    shared: &Shared,
    preference: &dyn Fn() -> Preference,
    ledger_path: &Path,
) -> Status {
    let settings = crate::paths::claude_config_home().join("settings.json");
    reconcile_at(
        shared,
        preference,
        &settings,
        ledger_path,
        &Seams::default(),
    )
}

pub(crate) fn reconcile_at(
    shared: &Shared,
    preference: &dyn Fn() -> Preference,
    settings_path: &Path,
    ledger_path: &Path,
    seams: &Seams<'_>,
) -> Status {
    if let Some(hook) = seams.before_lock {
        hook();
    }
    let _serial = locked(&shared.serial);
    let current = preference();
    let (path, mut outcome) = run(current.enabled, settings_path, ledger_path, seams);
    if !current.enabled {
        // Whatever the ledger still holds after an "off" is something this
        // app added that is still there.
        outcome.removal_pending = !load_ledger(ledger_path).is_empty();
    }
    let status = Status::from_outcome(current, &path, outcome);
    match status.state {
        StatusState::Invalid
        | StatusState::Unsupported
        | StatusState::Busy
        | StatusState::Error => {
            log::warn!(
                "account dialog: {} was not changed ({:?}: {})",
                status.path,
                status.state,
                status.detail.as_deref().unwrap_or("see state")
            )
        }
        _ => log::info!(
            "account dialog: enabled={}, {} is {:?}",
            status.enabled,
            status.path,
            status.state
        ),
    }
    shared.publish(status.clone());
    status
}

fn run(
    enabled: bool,
    settings_path: &Path,
    ledger_path: &Path,
    seams: &Seams<'_>,
) -> (PathBuf, Outcome) {
    let lock_path = ledger_path.with_extension("lock");
    let timeout = seams.lock_timeout.unwrap_or(LOCK_TIMEOUT);
    let _lock = match crate::locking::acquire_or_err(&lock_path, timeout) {
        Ok(lock) => lock,
        Err(error) => {
            log::warn!("account dialog: could not take the lock: {error}");
            let outcome = match error {
                crate::locking::LockingError::Timeout { .. } => {
                    Outcome::with_detail(StatusState::Busy, LOCK_BUSY)
                }
                crate::locking::LockingError::Io { .. } => {
                    Outcome::with_detail(StatusState::Error, LOCK_FAILED)
                }
            };
            return (settings_path.to_path_buf(), outcome);
        }
    };
    let mut ledger = load_ledger(ledger_path);
    let (target, mut outcome) =
        reconcile_path(enabled, settings_path, &mut ledger, ledger_path, seams);
    if !enabled {
        // Off undoes everything this app added, also in a config folder that
        // is no longer the active one.
        let key = key_of(&target);
        let others: Vec<String> = ledger
            .keys()
            .filter(|other| **other != key)
            .cloned()
            .collect();
        let mut all_done = true;
        for other in others {
            if !clean_other(&other, &mut ledger, ledger_path, seams) {
                all_done = false;
            }
        }
        if !all_done && outcome.state == StatusState::Off {
            outcome = Outcome::with_detail(StatusState::Error, OTHER_FOLDER);
        }
    }
    (target, outcome)
}

/// One file's worth of "off" for a ledger entry that is not the active file.
/// `true` when nothing of ours is left there.
fn clean_other(key: &str, ledger: &mut Ledger, ledger_path: &Path, seams: &Seams<'_>) -> bool {
    let path = PathBuf::from(key);
    let (real, outcome) = reconcile_path(false, &path, ledger, ledger_path, seams);
    if outcome.state != StatusState::Off {
        return false;
    }
    if key_of(&real) != key {
        // The path now leads somewhere else, so the claim no longer describes
        // anything we can check.
        return retire(ledger, ledger_path, key).is_ok();
    }
    true
}

/// How one pass over a file ended.
enum Step {
    Done(Outcome),
    /// The file changed under us: look again.
    Retry,
}

/// Everything one pass needs to know.
struct Job<'a> {
    enabled: bool,
    /// The path as the caller spelled it, resolved again before publishing.
    settings_path: &'a Path,
    /// Its real location.
    target: &'a Path,
    /// The ledger key for `target`.
    key: &'a str,
    ledger_path: &'a Path,
    seams: &'a Seams<'a>,
}

fn reconcile_path(
    enabled: bool,
    settings_path: &Path,
    ledger: &mut Ledger,
    ledger_path: &Path,
    seams: &Seams<'_>,
) -> (PathBuf, Outcome) {
    for attempt in 0..MAX_TRIES {
        let target = match resolve(settings_path) {
            Ok(target) => target,
            Err(outcome) => return (settings_path.to_path_buf(), outcome),
        };
        let key = key_of(&target);
        let job = Job {
            enabled,
            settings_path,
            target: &target,
            key: &key,
            ledger_path,
            seams,
        };
        match attempt_once(&job, ledger, attempt) {
            Step::Done(outcome) => return (target, outcome),
            Step::Retry => {}
        }
    }
    (
        settings_path.to_path_buf(),
        Outcome::with_detail(StatusState::Busy, KEPT_CHANGING),
    )
}

/// One read, plan, stage, check and publish.
fn attempt_once(job: &Job<'_>, ledger: &mut Ledger, attempt: u8) -> Step {
    let before = match snapshot(job.target) {
        Ok(snapshot) => snapshot,
        Err(error) => {
            log::warn!(
                "account dialog: could not read {}: {error}",
                job.target.display()
            );
            return Step::Done(Outcome::with_detail(StatusState::Error, READ_FAILED));
        }
    };
    let text = if before.existed {
        match std::str::from_utf8(&before.bytes) {
            Ok(text) => Some(text),
            Err(_) => return Step::Done(Outcome::of(StatusState::Invalid)),
        }
    } else {
        None
    };
    let view = match text.map(|text| splice::view(text, ENV_KEY)) {
        None => None,
        Some(Ok(view)) => Some(view),
        Some(Err(fault)) => return Step::Done(fault_outcome(fault)),
    };
    let value = view
        .as_ref()
        .map_or(KeyValue::Missing, |view| view.key_value());

    // A claim only means something while our `"1"` is still there.
    let mut owned: Option<Added> = ledger.get(job.key).map(|entry| entry.added);
    if owned.is_some() && value != KeyValue::One {
        if let Err(error) = retire(ledger, job.ledger_path, job.key) {
            log::warn!("account dialog: could not update the ledger: {error}");
            return Step::Done(Outcome::with_detail(StatusState::Error, LEDGER_FAILED));
        }
        owned = None;
    }

    let (new_text, added) = if job.enabled {
        match value {
            KeyValue::One => return Step::Done(Outcome::of(StatusState::Applied)),
            KeyValue::Zero => return Step::Done(Outcome::user_value(UserValue::Off)),
            KeyValue::Other => return Step::Done(Outcome::user_value(UserValue::Other)),
            KeyValue::Missing => {}
        }
        match (&view, text) {
            (Some(view), Some(text)) => (
                view.add_key(ENV_KEY).apply(text),
                Added {
                    created_file: false,
                    created_env: !view.has_env(),
                },
            ),
            _ => (
                MISSING_FILE.to_string(),
                Added {
                    created_file: true,
                    created_env: true,
                },
            ),
        }
    } else {
        let (Some(owned), Some(view), Some(text)) = (owned, &view, text) else {
            return Step::Done(Outcome::of(StatusState::Off));
        };
        match view.remove_key(owned.created_env) {
            Some(edit) => (edit.apply(text), owned),
            None => return Step::Done(Outcome::of(StatusState::Off)),
        }
    };

    // Stage, look again, publish.
    let bytes = new_text.into_bytes();
    let staged = match crate::durable_fs::stage_sibling(
        job.target,
        &bytes,
        file_mode(job.target, before.existed),
    ) {
        Ok(staged) => staged,
        Err(error) => {
            log::warn!(
                "account dialog: could not stage {}: {error}",
                job.target.display()
            );
            return Step::Done(Outcome::with_detail(StatusState::Error, WRITE_FAILED));
        }
    };
    let stage_path = staged.path().to_path_buf();
    if let Some(hook) = job.seams.after_stage {
        hook(attempt);
    }
    match unchanged(job, &before) {
        Ok(true) => {}
        Ok(false) => {
            let _ = std::fs::remove_file(&stage_path);
            return Step::Retry;
        }
        Err(outcome) => {
            let _ = std::fs::remove_file(&stage_path);
            return Step::Done(outcome);
        }
    }
    if job.seams.inject == Some(Inject::BeforePublish) {
        let _ = std::fs::remove_file(&stage_path);
        return Step::Done(Outcome::with_detail(StatusState::Error, WRITE_FAILED));
    }
    let result = if before.existed {
        replace_existing(staged, job.target, &bytes)
    } else {
        create_absent(&stage_path, job.target, &bytes)
    };
    let published = match (result, job.seams.inject) {
        (Published::Durable, Some(Inject::AfterPublish)) => Published::NotDurable,
        (other, _) => other,
    };
    let durable = match published {
        Published::Raced => return Step::Retry,
        Published::Failed => {
            return Step::Done(Outcome::with_detail(StatusState::Error, WRITE_FAILED))
        }
        Published::Durable => true,
        Published::NotDurable => false,
    };

    // The ledger follows the file, never leads it.
    let saved = if job.enabled {
        ledger.insert(
            job.key.to_string(),
            LedgerEntry {
                added,
                added_at: chrono::Utc::now().to_rfc3339(),
            },
        );
        save_ledger(job.ledger_path, ledger)
    } else if durable {
        ledger.remove(job.key);
        save_ledger(job.ledger_path, ledger)
    } else {
        // Removed but not known to be durable: keep the claim.
        Ok(())
    };
    if let Err(error) = saved {
        log::warn!("account dialog: could not update the ledger: {error}");
        return Step::Done(Outcome::with_detail(StatusState::Error, LEDGER_FAILED));
    }
    if !durable {
        return Step::Done(Outcome::with_detail(StatusState::Error, NOT_CONFIRMED));
    }
    Step::Done(Outcome::of(if job.enabled {
        StatusState::Applied
    } else {
        StatusState::Off
    }))
}

/// Is the file still exactly as `before` saw it, at the same real location?
fn unchanged(job: &Job<'_>, before: &Snapshot) -> Result<bool, Outcome> {
    let again = resolve(job.settings_path)?;
    if again != job.target {
        return Ok(false);
    }
    match snapshot(job.target) {
        Ok(now) => Ok(now == *before),
        Err(error) => {
            log::warn!(
                "account dialog: could not read {}: {error}",
                job.target.display()
            );
            Err(Outcome::with_detail(StatusState::Error, READ_FAILED))
        }
    }
}

/// How publishing went.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Published {
    /// In place and synced.
    Durable,
    /// In place, but the sync after it failed.
    NotDurable,
    /// A file appeared where we meant to create one.
    Raced,
    Failed,
}

/// Rename the stage over an existing file. If that reports an error, the
/// rename may still have happened (the directory sync comes after it), so the
/// file is read to tell the two apart.
fn replace_existing(
    staged: crate::durable_fs::StagedFile,
    target: &Path,
    bytes: &[u8],
) -> Published {
    let stage_path = staged.path().to_path_buf();
    match staged.commit() {
        Ok(()) => Published::Durable,
        Err(error) => {
            log::warn!(
                "account dialog: replacing {} reported an error: {error}",
                target.display()
            );
            let _ = std::fs::remove_file(&stage_path);
            match std::fs::read(target) {
                Ok(now) if now == bytes => Published::NotDurable,
                _ => Published::Failed,
            }
        }
    }
}

/// Create a file that did not exist, unless someone else did first: a hard
/// link fails when the target exists, where a rename would replace it.
fn create_absent(stage_path: &Path, target: &Path, bytes: &[u8]) -> Published {
    match std::fs::hard_link(stage_path, target) {
        Ok(()) => {
            let _ = std::fs::remove_file(stage_path);
            synced(target)
        }
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            let _ = std::fs::remove_file(stage_path);
            Published::Raced
        }
        Err(error) => {
            // No hard links here (some network and FAT file systems).
            log::info!(
                "account dialog: no hard link for {} ({error}); creating the file directly",
                target.display()
            );
            let _ = std::fs::remove_file(stage_path);
            create_new_file(target, bytes)
        }
    }
}

fn create_new_file(target: &Path, bytes: &[u8]) -> Published {
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = match options.open(target) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => return Published::Raced,
        Err(error) => {
            log::warn!(
                "account dialog: could not create {}: {error}",
                target.display()
            );
            return Published::Failed;
        }
    };
    if let Err(error) = file.write_all(bytes).and_then(|()| file.sync_all()) {
        log::warn!(
            "account dialog: could not write {}: {error}",
            target.display()
        );
        drop(file);
        let _ = std::fs::remove_file(target);
        return Published::Failed;
    }
    synced(target)
}

fn synced(target: &Path) -> Published {
    match crate::durable_fs::sync_parent(target) {
        Ok(()) => Published::Durable,
        Err(error) => {
            log::warn!("account dialog: {error}");
            Published::NotDurable
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{env_lock, EnvGuard};
    use std::sync::atomic::{AtomicBool, Ordering};

    const KEY_LINE: &str = "\"CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG\": \"1\"";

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

    fn pref(enabled: bool) -> impl Fn() -> Preference {
        move || Preference {
            enabled,
            revision: 1,
        }
    }

    fn run_with(d: &Dirs, enabled: bool, seams: &Seams<'_>) -> Status {
        reconcile_at(
            &Shared::default(),
            &pref(enabled),
            &d.settings,
            &d.ledger,
            seams,
        )
    }

    fn run(d: &Dirs, enabled: bool) -> Status {
        run_with(d, enabled, &Seams::default())
    }

    fn ledger_of(d: &Dirs) -> Ledger {
        load_ledger(&d.ledger)
    }

    /// The ledger key of a file that exists.
    fn key_for(path: &Path) -> String {
        key_of(&std::fs::canonicalize(path).unwrap())
    }

    fn stage_files(d: &Dirs) -> Vec<String> {
        std::fs::read_dir(d.settings.parent().unwrap())
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .filter(|name| name.ends_with(".stage"))
            .collect()
    }

    // -- the file ----------------------------------------------------------------

    #[test]
    fn a_missing_file_is_created_with_just_our_key_and_recorded() {
        let d = dirs();
        let status = run(&d, true);
        assert_eq!(status.state, StatusState::Applied);
        assert_eq!(
            read(&d.settings),
            "{\n  \"env\": {\n    \"CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG\": \"1\"\n  }\n}\n"
        );
        let ledger = ledger_of(&d);
        let entry = ledger.get(&key_for(&d.settings)).unwrap();
        assert!(entry.added.created_file && entry.added.created_env);
        assert!(!entry.added_at.is_empty());
        assert_eq!(
            status.path,
            display_path(&std::fs::canonicalize(&d.settings).unwrap())
        );
        assert!(!status.removal_pending);
        assert!(stage_files(&d).is_empty());
    }

    #[test]
    fn a_file_we_created_becomes_an_empty_object_not_a_deleted_file() {
        let d = dirs();
        run(&d, true);
        let status = run(&d, false);
        assert_eq!(status.state, StatusState::Off);
        assert_eq!(read(&d.settings), "{}\n");
        assert!(ledger_of(&d).is_empty());
    }

    #[test]
    fn enabling_twice_leaves_the_bytes_and_the_ledger_identical() {
        let d = dirs();
        std::fs::write(&d.settings, "{\n  \"theme\": \"dark\"\n}\n").unwrap();
        run(&d, true);
        let first = std::fs::read(&d.settings).unwrap();
        let ledger_first = std::fs::read(&d.ledger).unwrap();
        let status = run(&d, true);
        assert_eq!(status.state, StatusState::Applied);
        assert_eq!(std::fs::read(&d.settings).unwrap(), first);
        assert_eq!(std::fs::read(&d.ledger).unwrap(), ledger_first);
    }

    #[test]
    fn enabling_and_disabling_gives_the_original_bytes_back_for_every_layout() {
        let originals: [&[u8]; 10] = [
            b"{\n  \"theme\": \"dark\",\n  \"env\": {\n    \"A\": \"b\"\n  },\n  \"model\": \"opus\"\n}\n",
            b"{\n    \"theme\": \"dark\"\n}\n",
            b"{\n\t\"theme\": \"dark\"\n}\n",
            b"{\r\n  \"theme\": \"dark\"\r\n}\r\n",
            b"{\"theme\":\"dark\"}",
            b"\xef\xbb\xbf{\n  \"theme\": \"dark\"\n}\n",
            b"{\n  \"theme\": \"dark\"\n}",
            b"{\n  \"env\": {}\n}\n",
            b"{\n  \"big\": 12345678901234567890.123,\n  \"dup\": {\"a\": 1, \"a\": 2}\n}\n",
            b"{}",
        ];
        for original in originals {
            let d = dirs();
            std::fs::write(&d.settings, original).unwrap();
            assert_eq!(run(&d, true).state, StatusState::Applied);
            assert_ne!(std::fs::read(&d.settings).unwrap(), original);
            assert_eq!(run(&d, false).state, StatusState::Off);
            assert_eq!(
                std::fs::read(&d.settings).unwrap(),
                original,
                "{}",
                String::from_utf8_lossy(original)
            );
            assert!(ledger_of(&d).is_empty());
        }
    }

    #[test]
    fn a_number_with_more_digits_than_a_double_survives_byte_for_byte() {
        let d = dirs();
        std::fs::write(&d.settings, "{\"big\": 12345678901234567890.123}\n").unwrap();
        run(&d, true);
        assert!(read(&d.settings).contains("12345678901234567890.123"));
    }

    #[test]
    fn disabling_without_a_ledger_entry_changes_nothing() {
        let d = dirs();
        let theirs = "{\n  \"env\": {\n    \"CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG\": \"1\"\n  }\n}\n";
        std::fs::write(&d.settings, theirs).unwrap();
        let status = run(&d, false);
        assert_eq!(status.state, StatusState::Off);
        assert_eq!(read(&d.settings), theirs);
    }

    #[test]
    fn a_value_of_one_the_user_set_is_not_recorded_or_removed() {
        let d = dirs();
        let theirs = "{\n  \"env\": {\n    \"CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG\": \"1\"\n  }\n}\n";
        std::fs::write(&d.settings, theirs).unwrap();
        assert_eq!(run(&d, true).state, StatusState::Applied);
        assert!(ledger_of(&d).is_empty());
        run(&d, false);
        assert_eq!(read(&d.settings), theirs);
    }

    #[test]
    fn a_users_own_value_is_never_changed_recorded_or_removed() {
        let cases = [
            ("\"0\"", UserValue::Off),
            ("\"true\"", UserValue::Other),
            ("1", UserValue::Other),
            ("null", UserValue::Other),
            ("{\"x\":\"y\"}", UserValue::Other),
        ];
        for (value, kind) in cases {
            let d = dirs();
            let original =
                format!("{{\"env\":{{\"CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG\":{value}}}}}");
            std::fs::write(&d.settings, &original).unwrap();
            let on = run(&d, true);
            assert_eq!(on.state, StatusState::UserValue, "{value}");
            assert_eq!(on.user_value, Some(kind), "{value}");
            assert_eq!(read(&d.settings), original);
            assert!(ledger_of(&d).is_empty());
            assert_eq!(run(&d, false).state, StatusState::Off);
            assert_eq!(read(&d.settings), original);
        }
    }

    #[test]
    fn text_that_is_not_json_is_reported_and_left_byte_for_byte() {
        for original in ["{ nope", "", "{\"a\":1,}", "{\"a\":1} {}"] {
            let d = dirs();
            std::fs::write(&d.settings, original).unwrap();
            let status = run(&d, true);
            assert_eq!(status.state, StatusState::Invalid, "{original:?}");
            assert_eq!(read(&d.settings), original);
            assert!(ledger_of(&d).is_empty());
            assert_eq!(run(&d, false).state, StatusState::Invalid);
            assert_eq!(read(&d.settings), original);
        }
    }

    #[test]
    fn a_file_that_is_not_utf8_is_reported_as_invalid() {
        let d = dirs();
        std::fs::write(&d.settings, b"{\"a\":\"\xff\"}").unwrap();
        assert_eq!(run(&d, true).state, StatusState::Invalid);
        assert_eq!(std::fs::read(&d.settings).unwrap(), b"{\"a\":\"\xff\"}");
    }

    #[test]
    fn a_shape_the_app_does_not_edit_is_unsupported_and_untouched() {
        let cases = [
            "{\"env\":[]}",
            "{\"env\":null}",
            "[]",
            "{\"a\":1,\"a\":2}",
            "{\"env\":{\"A\":1,\"A\":2}}",
            "{\"env\":{},\"env\":{}}",
        ];
        for original in cases {
            let d = dirs();
            std::fs::write(&d.settings, original).unwrap();
            let status = run(&d, true);
            assert_eq!(status.state, StatusState::Unsupported, "{original}");
            assert_eq!(read(&d.settings), original);
            assert!(ledger_of(&d).is_empty());
        }
    }

    // -- ownership ---------------------------------------------------------------

    #[test]
    fn a_claim_is_retired_when_the_user_changes_the_value() {
        let d = dirs();
        run(&d, true);
        let changed = read(&d.settings).replace("\"1\"", "\"0\"");
        std::fs::write(&d.settings, &changed).unwrap();
        let status = run(&d, true);
        assert_eq!(status.state, StatusState::UserValue);
        assert!(ledger_of(&d).is_empty());
        assert_eq!(run(&d, false).state, StatusState::Off);
        assert_eq!(read(&d.settings), changed);
    }

    #[test]
    fn a_claim_is_retired_when_the_user_removes_the_key() {
        let d = dirs();
        run(&d, true);
        std::fs::write(&d.settings, "{}\n").unwrap();
        assert_eq!(run(&d, false).state, StatusState::Off);
        assert!(ledger_of(&d).is_empty());
        // Their own "1", added later, is not ours to remove.
        let theirs = "{\"env\":{\"CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG\":\"1\"}}";
        std::fs::write(&d.settings, theirs).unwrap();
        run(&d, false);
        assert_eq!(read(&d.settings), theirs);
    }

    #[test]
    fn a_claim_for_a_file_that_is_gone_is_retired() {
        let d = dirs();
        run(&d, true);
        std::fs::remove_file(&d.settings).unwrap();
        assert_eq!(run(&d, false).state, StatusState::Off);
        assert!(ledger_of(&d).is_empty());
        assert!(!d.settings.exists());
    }

    #[test]
    fn a_failure_after_the_file_was_replaced_keeps_the_ownership() {
        let d = dirs();
        let seams = Seams {
            inject: Some(Inject::AfterPublish),
            ..Seams::default()
        };
        let status = run_with(&d, true, &seams);
        assert_eq!(status.state, StatusState::Error);
        assert_eq!(status.detail.as_deref(), Some(NOT_CONFIRMED));
        assert!(read(&d.settings).contains(KEY_LINE));
        assert!(ledger_of(&d).contains_key(&key_for(&d.settings)));
        // The key is ours, so turning the setting off still removes it.
        assert_eq!(run(&d, false).state, StatusState::Off);
        assert!(!read(&d.settings).contains(KEY_LINE));
        assert!(ledger_of(&d).is_empty());
    }

    #[test]
    fn a_failure_before_the_file_is_replaced_records_nothing() {
        let d = dirs();
        std::fs::write(&d.settings, "{\"a\":1}").unwrap();
        let seams = Seams {
            inject: Some(Inject::BeforePublish),
            ..Seams::default()
        };
        let status = run_with(&d, true, &seams);
        assert_eq!(status.state, StatusState::Error);
        assert_eq!(read(&d.settings), "{\"a\":1}");
        assert!(ledger_of(&d).is_empty());
        assert!(stage_files(&d).is_empty());
    }

    #[test]
    fn a_failure_after_a_removal_keeps_the_claim_until_the_file_is_checked_again() {
        let d = dirs();
        run(&d, true);
        let seams = Seams {
            inject: Some(Inject::AfterPublish),
            ..Seams::default()
        };
        let status = run_with(&d, false, &seams);
        assert_eq!(status.state, StatusState::Error);
        assert!(status.removal_pending);
        assert!(!read(&d.settings).contains(KEY_LINE));
        assert!(!ledger_of(&d).is_empty());
        // Next time the key is seen to be gone and the claim is dropped.
        let again = run(&d, false);
        assert_eq!(again.state, StatusState::Off);
        assert!(!again.removal_pending);
        assert!(ledger_of(&d).is_empty());
    }

    // -- the second look ---------------------------------------------------------

    #[test]
    fn a_change_made_after_staging_is_kept_and_the_edit_is_planned_again() {
        let d = dirs();
        std::fs::write(&d.settings, "{\n  \"theme\": \"dark\"\n}\n").unwrap();
        let path = d.settings.clone();
        let hook = move |attempt: u8| {
            if attempt == 0 {
                std::fs::write(
                    &path,
                    "{\n  \"theme\": \"dark\",\n  \"model\": \"opus\"\n}\n",
                )
                .unwrap();
            }
        };
        let seams = Seams {
            after_stage: Some(&hook),
            ..Seams::default()
        };
        let status = run_with(&d, true, &seams);
        assert_eq!(status.state, StatusState::Applied);
        let text = read(&d.settings);
        assert!(text.contains("\"model\": \"opus\""), "{text}");
        assert!(text.contains(KEY_LINE), "{text}");
        assert!(stage_files(&d).is_empty());
    }

    #[test]
    fn a_file_that_keeps_changing_ends_as_busy_with_the_users_text_intact() {
        let d = dirs();
        std::fs::write(&d.settings, "{\"n\":-1}").unwrap();
        let path = d.settings.clone();
        let hook = move |attempt: u8| {
            std::fs::write(&path, format!("{{\"n\":{attempt}}}")).unwrap();
        };
        let seams = Seams {
            after_stage: Some(&hook),
            ..Seams::default()
        };
        let status = run_with(&d, true, &seams);
        assert_eq!(status.state, StatusState::Busy);
        assert_eq!(read(&d.settings), "{\"n\":2}");
        assert!(ledger_of(&d).is_empty());
        assert!(stage_files(&d).is_empty());
    }

    #[test]
    fn a_file_someone_else_creates_after_staging_is_not_overwritten() {
        let d = dirs();
        let path = d.settings.clone();
        let hook = move |attempt: u8| {
            if attempt == 0 {
                std::fs::write(&path, "{\"mine\":true}\n").unwrap();
            }
        };
        let seams = Seams {
            after_stage: Some(&hook),
            ..Seams::default()
        };
        let status = run_with(&d, true, &seams);
        assert_eq!(status.state, StatusState::Applied);
        let text = read(&d.settings);
        assert!(text.contains("\"mine\":true"), "{text}");
        assert!(
            text.contains("CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG"),
            "{text}"
        );
        let ledger = ledger_of(&d);
        let entry = ledger.get(&key_for(&d.settings)).unwrap();
        assert!(!entry.added.created_file);
        assert!(stage_files(&d).is_empty());
    }

    #[test]
    fn creating_a_file_never_replaces_one_that_appeared() {
        let d = dirs();
        let target = d.settings.clone();
        std::fs::write(&target, "theirs").unwrap();
        let stage = target.with_file_name(".settings.json.test.stage");
        std::fs::write(&stage, "ours").unwrap();
        assert_eq!(create_absent(&stage, &target, b"ours"), Published::Raced);
        assert_eq!(read(&target), "theirs");
        assert!(!stage.exists());
        assert_eq!(create_new_file(&target, b"ours"), Published::Raced);
        assert_eq!(read(&target), "theirs");
    }

    #[test]
    fn creating_a_missing_file_works_both_ways() {
        let d = dirs();
        let target = d.settings.clone();
        let stage = target.with_file_name(".settings.json.test.stage");
        std::fs::write(&stage, "ours").unwrap();
        assert_eq!(create_absent(&stage, &target, b"ours"), Published::Durable);
        assert_eq!(read(&target), "ours");
        assert!(!stage.exists());
        let other = target.with_file_name("other.json");
        assert_eq!(create_new_file(&other, b"direct"), Published::Durable);
        assert_eq!(read(&other), "direct");
    }

    #[cfg(unix)]
    #[test]
    fn a_file_replaced_by_a_link_after_staging_is_not_replaced() {
        let d = dirs();
        std::fs::write(&d.settings, "{\"a\":1}").unwrap();
        let other = d.settings.parent().unwrap().join("elsewhere.json");
        std::fs::write(&other, "{\"b\":2}").unwrap();
        let settings = d.settings.clone();
        let other_for_hook = other.clone();
        let hook = move |attempt: u8| {
            if attempt == 0 {
                std::fs::remove_file(&settings).unwrap();
                std::os::unix::fs::symlink(&other_for_hook, &settings).unwrap();
            }
        };
        let seams = Seams {
            after_stage: Some(&hook),
            ..Seams::default()
        };
        let status = run_with(&d, true, &seams);
        assert_eq!(status.state, StatusState::Applied);
        assert!(std::fs::symlink_metadata(&d.settings)
            .unwrap()
            .file_type()
            .is_symlink());
        let text = read(&other);
        assert!(text.contains("\"b\":2"), "{text}");
        assert!(
            text.contains("CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG"),
            "{text}"
        );
        assert!(stage_files(&d).is_empty());
    }

    // -- links, aliases, modes ---------------------------------------------------

    #[cfg(unix)]
    #[test]
    fn a_symlinked_settings_file_is_edited_through_the_link() {
        let d = dirs();
        let real = d.settings.parent().unwrap().join("dotfiles-settings.json");
        std::fs::write(&real, "{\n  \"theme\": \"dark\"\n}\n").unwrap();
        std::os::unix::fs::symlink(&real, &d.settings).unwrap();
        assert_eq!(run(&d, true).state, StatusState::Applied);
        assert!(std::fs::symlink_metadata(&d.settings)
            .unwrap()
            .file_type()
            .is_symlink());
        assert!(read(&real).contains(KEY_LINE));
        assert_eq!(run(&d, false).state, StatusState::Off);
        assert_eq!(read(&real), "{\n  \"theme\": \"dark\"\n}\n");
    }

    #[cfg(unix)]
    #[test]
    fn a_broken_symlink_is_reported_not_replaced() {
        let d = dirs();
        let gone = d.settings.parent().unwrap().join("missing.json");
        std::os::unix::fs::symlink(&gone, &d.settings).unwrap();
        let status = run(&d, true);
        assert_eq!(status.state, StatusState::Error);
        assert_eq!(status.detail.as_deref(), Some(LINK_BROKEN));
        assert!(std::fs::symlink_metadata(&d.settings)
            .unwrap()
            .file_type()
            .is_symlink());
        assert!(!gone.exists());
    }

    #[cfg(unix)]
    #[test]
    fn a_folder_alias_and_the_real_folder_are_one_file() {
        let d = dirs();
        let root = d.settings.parent().unwrap().parent().unwrap().to_path_buf();
        let alias = root.join("alias");
        std::os::unix::fs::symlink(root.join("claude"), &alias).unwrap();
        let through_alias = alias.join("settings.json");
        let shared = Shared::default();
        let on = reconcile_at(
            &shared,
            &pref(true),
            &through_alias,
            &d.ledger,
            &Seams::default(),
        );
        assert_eq!(on.state, StatusState::Applied);
        assert!(read(&d.settings).contains(KEY_LINE));
        assert_eq!(ledger_of(&d).len(), 1);
        // Turned off by way of the real path, the key still comes out.
        let off = reconcile_at(
            &shared,
            &pref(false),
            &d.settings,
            &d.ledger,
            &Seams::default(),
        );
        assert_eq!(off.state, StatusState::Off);
        assert_eq!(read(&d.settings), "{}\n");
        assert!(ledger_of(&d).is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn a_folder_name_that_is_not_text_is_refused_before_anything_is_written() {
        use std::os::unix::ffi::OsStrExt;
        let d = dirs();
        let odd = d
            .settings
            .parent()
            .unwrap()
            .join(std::ffi::OsStr::from_bytes(b"bad\xff"))
            .join("settings.json");
        let status = reconcile_at(
            &Shared::default(),
            &pref(true),
            &odd,
            &d.ledger,
            &Seams::default(),
        );
        assert_eq!(status.state, StatusState::Unsupported);
        assert_eq!(status.detail.as_deref(), Some(PATH_UNSUPPORTED));
        assert!(!odd.parent().unwrap().exists());
        assert!(ledger_of(&d).is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn a_new_file_is_private_and_an_existing_mode_is_kept() {
        use std::os::unix::fs::PermissionsExt;
        let d = dirs();
        run(&d, true);
        let mode = std::fs::metadata(&d.settings).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);

        let d = dirs();
        std::fs::write(&d.settings, "{}").unwrap();
        std::fs::set_permissions(&d.settings, std::fs::Permissions::from_mode(0o644)).unwrap();
        run(&d, true);
        let mode = std::fs::metadata(&d.settings).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o644);
    }

    // -- other folders -----------------------------------------------------------

    #[test]
    fn off_removes_what_was_added_in_a_folder_that_is_no_longer_active() {
        let first = dirs();
        let second = dirs();
        let shared = Shared::default();
        // The same ledger, but the config folder changed between two launches.
        for settings in [&first.settings, &second.settings] {
            let status = reconcile_at(
                &shared,
                &pref(true),
                settings,
                &first.ledger,
                &Seams::default(),
            );
            assert_eq!(status.state, StatusState::Applied);
        }
        assert_eq!(ledger_of(&first).len(), 2);
        let off = reconcile_at(
            &shared,
            &pref(false),
            &second.settings,
            &first.ledger,
            &Seams::default(),
        );
        assert_eq!(off.state, StatusState::Off);
        assert!(!off.removal_pending);
        assert_eq!(read(&first.settings), "{}\n");
        assert_eq!(read(&second.settings), "{}\n");
        assert!(ledger_of(&first).is_empty());
    }

    #[test]
    fn enabling_writes_only_the_active_folder() {
        let first = dirs();
        let second = dirs();
        let shared = Shared::default();
        reconcile_at(
            &shared,
            &pref(true),
            &first.settings,
            &first.ledger,
            &Seams::default(),
        );
        let before = read(&first.settings);
        reconcile_at(
            &shared,
            &pref(true),
            &second.settings,
            &first.ledger,
            &Seams::default(),
        );
        assert_eq!(read(&first.settings), before);
    }

    // -- an off that could not finish --------------------------------------------

    #[test]
    fn an_off_that_could_not_finish_says_so_and_a_retry_completes_it() {
        let d = dirs();
        run(&d, true);
        let held =
            crate::locking::acquire_or_err(d.ledger.with_extension("lock"), Duration::from_secs(1))
                .unwrap();
        let seams = Seams {
            lock_timeout: Some(Duration::from_millis(100)),
            ..Seams::default()
        };
        let busy = run_with(&d, false, &seams);
        assert_eq!(busy.state, StatusState::Busy);
        assert_eq!(busy.detail.as_deref(), Some(LOCK_BUSY));
        assert!(busy.removal_pending);
        assert!(read(&d.settings).contains(KEY_LINE));

        drop(held);
        let done = run(&d, false);
        assert_eq!(done.state, StatusState::Off);
        assert!(!done.removal_pending);
        assert!(!read(&d.settings).contains(KEY_LINE));
    }

    #[test]
    fn an_off_on_a_file_that_cannot_be_read_still_reports_the_pending_removal() {
        let d = dirs();
        run(&d, true);
        std::fs::write(&d.settings, "{ broken").unwrap();
        let status = run(&d, false);
        assert_eq!(status.state, StatusState::Invalid);
        assert!(status.removal_pending);
        assert_eq!(read(&d.settings), "{ broken");
        assert!(!ledger_of(&d).is_empty());
    }

    // -- what runs when ----------------------------------------------------------

    #[test]
    fn a_start_up_run_that_was_waiting_never_puts_back_what_off_took_away() {
        let d = dirs();
        let shared = Shared::default();
        let saved = Mutex::new(Preference {
            enabled: true,
            revision: 1,
        });
        let read_saved = || *locked(&saved);
        reconcile_at(
            &shared,
            &read_saved,
            &d.settings,
            &d.ledger,
            &Seams::default(),
        );
        assert!(read(&d.settings).contains(KEY_LINE));

        let ready = AtomicBool::new(false);
        let go = AtomicBool::new(false);
        let (toggled, started) = std::thread::scope(|scope| {
            let startup = scope.spawn(|| {
                let hook = || {
                    ready.store(true, Ordering::SeqCst);
                    while !go.load(Ordering::SeqCst) {
                        std::thread::yield_now();
                    }
                };
                let seams = Seams {
                    before_lock: Some(&hook),
                    ..Seams::default()
                };
                reconcile_at(&shared, &read_saved, &d.settings, &d.ledger, &seams)
            });
            while !ready.load(Ordering::SeqCst) {
                std::thread::yield_now();
            }
            // Start-up is about to run; the user turns the setting off first.
            *locked(&saved) = Preference {
                enabled: false,
                revision: 2,
            };
            let toggled = reconcile_at(
                &shared,
                &read_saved,
                &d.settings,
                &d.ledger,
                &Seams::default(),
            );
            go.store(true, Ordering::SeqCst);
            (toggled, startup.join().unwrap())
        });

        assert_eq!(toggled.state, StatusState::Off);
        assert_eq!(started.state, StatusState::Off);
        assert_eq!(started.preference_revision, 2);
        assert!(!read(&d.settings).contains(KEY_LINE));
        let shown = shared.view(Preference {
            enabled: false,
            revision: 2,
        });
        assert_eq!(shown.state, StatusState::Off);
        assert!(!shown.enabled);
    }

    #[test]
    fn a_result_for_an_older_preference_never_replaces_a_newer_one() {
        let shared = Shared::default();
        let newer = Status::from_outcome(
            Preference {
                enabled: false,
                revision: 2,
            },
            Path::new("/a"),
            Outcome::of(StatusState::Off),
        );
        let older = Status::from_outcome(
            Preference {
                enabled: true,
                revision: 1,
            },
            Path::new("/a"),
            Outcome::of(StatusState::Applied),
        );
        assert!(shared.publish(newer));
        assert!(!shared.publish(older));
        let shown = shared.view(Preference {
            enabled: false,
            revision: 2,
        });
        assert_eq!(shown.state, StatusState::Off);
    }

    #[test]
    fn the_view_is_pending_until_a_result_for_this_preference_exists() {
        let d = dirs();
        let _lock = env_lock();
        let config = d.settings.parent().unwrap();
        let _env = EnvGuard::set("CLAUDE_CONFIG_DIR", config.to_str().unwrap());
        let shared = Shared::default();
        let first = Preference {
            enabled: true,
            revision: 1,
        };
        assert_eq!(shared.view(first).state, StatusState::Pending);
        reconcile_at(
            &shared,
            &pref(true),
            &d.settings,
            &d.ledger,
            &Seams::default(),
        );
        assert_eq!(shared.view(first).state, StatusState::Applied);
        let toggled = Preference {
            enabled: false,
            revision: 2,
        };
        let shown = shared.view(toggled);
        assert_eq!(shown.state, StatusState::Pending);
        assert!(!shown.enabled);
    }

    #[test]
    fn a_version_result_never_changes_the_file_status() {
        let shared = Shared::default();
        let d = dirs();
        let current = Preference {
            enabled: true,
            revision: 1,
        };
        let before = reconcile_at(
            &shared,
            &pref(true),
            &d.settings,
            &d.ledger,
            &Seams::default(),
        );
        assert_eq!(
            shared.view(current).claude_version,
            ClaudeVersion::pending()
        );

        shared.set_version(ClaudeVersion::from_detected(Some("2.1.336".to_string())));
        let shown = shared.view(current);
        assert_eq!(shown.state, before.state);
        assert_eq!(shown.path, before.path);
        assert_eq!(shown.claude_version.state, VersionState::Known);
        assert!(shown.claude_version.too_old);

        shared.set_version(ClaudeVersion::from_detected(None));
        let shown = shared.view(current);
        assert_eq!(shown.state, before.state);
        assert_eq!(shown.claude_version.state, VersionState::Unknown);
        assert!(!shown.claude_version.too_old);
    }

    #[test]
    fn versions_are_known_unknown_or_too_old() {
        let old = ClaudeVersion::from_detected(Some("2.1.336".to_string()));
        assert!(old.too_old && old.state == VersionState::Known);
        assert_eq!(old.value.as_deref(), Some("2.1.336"));
        let current = ClaudeVersion::from_detected(Some("2.1.337".to_string()));
        assert!(!current.too_old && current.state == VersionState::Known);
        let junk = ClaudeVersion::from_detected(Some("not a version".to_string()));
        assert_eq!(junk.state, VersionState::Unknown);
        assert_eq!(junk.value, None);
        assert_eq!(
            ClaudeVersion::from_detected(None).state,
            VersionState::Unknown
        );
    }

    // -- what the UI gets --------------------------------------------------------

    #[test]
    fn nothing_from_the_file_reaches_the_status() {
        let secret = "SECRET-PAYLOAD-9f3a";
        let files = [
            format!(
                "{{\"env\":{{\"CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG\":{{\"token\":\"{secret}\"}}}}}}"
            ),
            format!("{{\"env\":{{\"CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG\":\"{secret}\"}}}}"),
            format!("{{\"env\":[\"{secret}\"]}}"),
            format!("{{\"token\":\"{secret}\" nope"),
            format!("{{\"{secret}\":1,\"{secret}\":2}}"),
        ];
        for original in files {
            let d = dirs();
            std::fs::write(&d.settings, &original).unwrap();
            for enabled in [true, false] {
                let status = run(&d, enabled);
                let json = serde_json::to_string(&status).unwrap();
                assert!(!json.contains(secret), "{json}");
                assert!(!format!("{status:?}").contains(secret));
            }
        }
    }

    #[test]
    fn the_status_goes_to_the_ui_in_camel_case() {
        let mut status = Status::from_outcome(
            Preference {
                enabled: true,
                revision: 7,
            },
            Path::new("/x/settings.json"),
            Outcome::user_value(UserValue::Off),
        );
        status.claude_version = ClaudeVersion::from_detected(Some("2.1.336".to_string()));
        let value = serde_json::to_value(&status).unwrap();
        assert_eq!(value["state"], "userValue");
        assert_eq!(value["userValue"], "off");
        assert_eq!(value["enabled"], true);
        assert_eq!(value["preferenceRevision"], 7);
        assert_eq!(value["removalPending"], false);
        assert_eq!(value["detail"], serde_json::Value::Null);
        assert_eq!(value["path"], "/x/settings.json");
        assert_eq!(value["claudeVersion"]["state"], "known");
        assert_eq!(value["claudeVersion"]["value"], "2.1.336");
        assert_eq!(value["claudeVersion"]["tooOld"], true);
    }

    #[test]
    fn windows_verbatim_prefixes_are_not_shown() {
        assert_eq!(display_path(Path::new(r"\\?\C:\Users\x")), r"C:\Users\x");
        assert_eq!(
            display_path(Path::new(r"\\?\UNC\srv\share")),
            r"\\?\UNC\srv\share"
        );
        assert_eq!(display_path(Path::new("/home/x")), "/home/x");
    }

    // -- the public entry --------------------------------------------------------

    #[test]
    fn reconcile_uses_the_claude_config_dir_and_round_trips_byte_for_byte() {
        let d = dirs();
        let config = d.settings.parent().unwrap().to_path_buf();
        let original =
            "{\r\n  \"theme\": \"dark\",\r\n  \"env\": {\r\n    \"A\": \"b\"\r\n  }\r\n}\r\n";
        std::fs::write(&d.settings, original).unwrap();
        let _lock = env_lock();
        let _env = EnvGuard::set("CLAUDE_CONFIG_DIR", config.to_str().unwrap());
        let shared = Shared::default();

        let on = reconcile(&shared, &pref(true), &d.ledger);
        assert_eq!(on.state, StatusState::Applied);
        assert!(read(&d.settings).contains("CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG"));
        assert_ne!(read(&d.settings), original);

        let off = reconcile(&shared, &pref(false), &d.ledger);
        assert_eq!(off.state, StatusState::Off);
        assert_eq!(read(&d.settings), original);
        assert!(stage_files(&d).is_empty());
        assert!(ledger_of(&d).is_empty());
    }
}
