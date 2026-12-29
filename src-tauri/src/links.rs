//! Folders that always use one account.
//!
//! A linked account's login moves out of the vault into that account's own
//! Claude folder (its "home"), so one login is never in two places: renewing
//! one copy can sign the other out. While a chat is open there only Claude
//! renews it; otherwise the app does, like any other saved login.
//! A chat never gets that home directly. It is started with `CLAUDE_CONFIG_DIR`
//! set to its folder's pointer, a directory link to the Claude folder to use:
//! the normal one, or a linked account's home. Linking moves the pointer, so
//! chats that are already open follow, as they do when accounts are switched.
//!
//! Modelled on `cswap run` / `cswap map` from **claude-swap** (MIT License).

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::credentials::{self, CredentialStore};
use crate::model::{mask_email, Account, AccountKind};
use crate::paths;
use crate::switcher::{self, GuiStoreHost, SwitchError};

#[path = "../launcher/pointer.rs"]
mod pointer;

pub const SUPPORTED: bool = cfg!(any(unix, windows));

/// Written last when a home is set up: from then on the login lives there.
const MARKER: &str = ".cc-logins-home";
const RC_NOTE: &str = "# Added by CC Logins for linked folders";
/// Everything a chat keeps using after its folder's pointer moved. Not `plans`:
/// Claude asks before it saves one through a link, so they are copied instead.
const SHARED_DIRS: [&str; 17] = [
    "projects",
    "skills",
    "commands",
    "agents",
    "rules",
    "hooks",
    "output-styles",
    "plugins",
    "file-history",
    "session-env",
    "shell-snapshots",
    "tasks",
    "todos",
    "workflows",
    "agent-memory",
    "themes",
    "paste-cache",
];
const PLANS: &str = "plans";
const SHARED_FILES: [&str; 4] = [
    "settings.json",
    "keybindings.json",
    "CLAUDE.md",
    "history.jsonl",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Link {
    pub folder: PathBuf,
    pub account: u32,
}

#[derive(Default, Serialize, Deserialize)]
struct LinkFile {
    links: Vec<Link>,
}

/// Not in the app-data folder on Windows: its uninstaller can delete that, and
/// would follow the shared folders below into the user's own chats.
fn homes_dir() -> PathBuf {
    if cfg!(all(windows, not(test))) {
        paths::home_dir().join(".cc-logins").join("homes")
    } else {
        paths::backup_root().join("homes")
    }
}

fn links_file() -> PathBuf {
    homes_dir().join("links.json")
}

fn home_path(num: &str, email: &str) -> PathBuf {
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(email.trim().to_ascii_lowercase().as_bytes());
    homes_dir().join(format!("{num}-{}", &crate::hex::lower(&digest)[..8]))
}

/// The Claude folder that holds this account's login, if it is linked.
pub fn login_home(num: &str, email: &str) -> Option<PathBuf> {
    let home = home_path(num, email);
    home.join(MARKER).exists().then_some(home)
}

/// Whether `home` is a linked account's own Claude folder, and this account's.
pub fn is_home_of(home: &Path, account: u32) -> bool {
    let name = home
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned();
    home.parent() == Some(&homes_dir()) && name.starts_with(&format!("{account}-"))
}

/// Every home there is, signed in or not: a chat that started in one can still
/// be open after its folder was linked to another account.
pub fn homes() -> Vec<PathBuf> {
    let entries = std::fs::read_dir(homes_dir()).into_iter().flatten();
    entries
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.join(".claude.json").is_file())
        .collect()
}

pub fn read_links() -> Result<Vec<Link>, SwitchError> {
    match std::fs::read_to_string(links_file()) {
        Ok(text) => Ok(serde_json::from_str::<LinkFile>(&text)?.links),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(error) => Err(error.into()),
    }
}

/// Make `folder` use account `number`, or the account in use again (`None`).
pub fn set_link(folder: &Path, number: Option<u32>) -> Result<(), SwitchError> {
    if !SUPPORTED {
        return Err(SwitchError::InvalidInput(
            "linking folders doesn't work on this system".into(),
        ));
    }
    let _lock = crate::locking::acquire_or_err(
        switcher::vault_lock_path(),
        crate::locking::DEFAULT_TIMEOUT,
    )?;
    switcher::refuse_pending_recovery()?;
    let mut links = read_links()?;
    links.retain(|link| link.folder != folder);
    let mut is_new = false;
    if let Some(number) = number {
        if !folder.is_dir() {
            return Err(SwitchError::InvalidInput("that folder is gone".into()));
        }
        if let Some(why) = blocked() {
            return Err(SwitchError::InvalidInput(why));
        }
        if crate::linked_settings::folder_has_key(folder) {
            return Err(SwitchError::InvalidInput(
                "this folder has its own API key in .claude/settings.json, and Claude uses that before any link".into(),
            ));
        }
        let account = switcher::read_accounts()?
            .into_iter()
            .find(|account| account.number == number)
            .ok_or_else(|| SwitchError::UnknownAccount(number.to_string()))?;
        if account.kind == AccountKind::ApiKey {
            return Err(SwitchError::InvalidInput(
                "an API key can't be linked to a folder yet".into(),
            ));
        }
        if !account.linked {
            if account.active {
                return Err(SwitchError::InvalidInput(
                    "that account is in use everywhere now; switch to another one first".into(),
                ));
            }
            move_in(&number.to_string(), &account.email)?;
            is_new = true;
        }
        links.push(Link {
            folder: folder.to_path_buf(),
            account: number,
        });
    }
    let rows = save(&links)?;
    let had_name = names_the_same(
        &paths::claude_config_home().join(".claude.json"),
        &paths::global_config_path(),
    );
    share_name(true);
    // Asked together with the name link when that was missing too.
    #[cfg(windows)]
    if is_new && had_name && !copies().is_empty() {
        ask_for_files(None);
    }
    #[cfg(not(windows))]
    let _ = (is_new, had_name);
    let moved = point_all(&rows);
    move_out_unused(&links);
    moved
}

/// Why no folder can be linked on this computer, as a sentence.
pub fn blocked() -> Option<String> {
    if cfg!(unix) && !matches!(shell().as_str(), "zsh" | "bash") {
        return Some(format!(
            "Your terminal uses {}. Linked folders work in zsh and bash.",
            shell()
        ));
    }
    crate::linked_settings::blocked()
}

/// Our program on Windows, written the way settings of other apps take it.
pub fn launcher() -> Option<String> {
    #[cfg(windows)]
    return crate::windows_launcher::program(&homes_dir())
        .map(|file| file.to_string_lossy().replace('\\', "/"));
    #[cfg(not(windows))]
    None
}

/// Whether linking has put anything on this computer.
pub fn is_set_up() -> bool {
    homes_dir().join("links.tsv").exists()
}

/// Whether the next link is the first one here, so terminals that are open now
/// haven't read our line and go on without it. Windows finds our program itself.
pub fn needs_new_terminal() -> bool {
    cfg!(unix) && !is_set_up()
}

/// Undo everything this app added outside its own folder, for the uninstaller
/// and "Remove from this computer". Chats that are open go back to the normal
/// account; the last one to close takes its own pointer away.
pub fn remove_all() -> Result<(), SwitchError> {
    let _lock = crate::locking::acquire_or_err(
        switcher::vault_lock_path(),
        crate::locking::DEFAULT_TIMEOUT,
    )?;
    if !homes_dir().exists() {
        return Ok(());
    }
    point_all("")?;
    drop_pointers(|_| true);
    save(&[])?;
    move_out_unused(&[]);
    #[cfg(windows)]
    crate::windows_launcher::uninstall(&homes_dir())?;
    set_shell_line(false)?;
    for name in ["links.tsv", "links.json", "claude.sh"] {
        let _ = std::fs::remove_file(homes_dir().join(name));
    }
    for home in homes() {
        // Only what this app made: links into the normal Claude folder, and the
        // account's own copy of the settings. A login still there is kept.
        if home.join(MARKER).exists() {
            continue;
        }
        bring_all(&home)?;
        remove_home(&home)?;
    }
    if open_folders().is_empty() {
        unshare_name();
        let _ = std::fs::remove_dir(open_dir());
        let _ = std::fs::remove_file(homes_dir().join("front").join("security"));
        let _ = std::fs::remove_dir(homes_dir().join("front"));
        let _ = std::fs::remove_dir(homes_dir());
        #[cfg(all(windows, not(test)))]
        let _ = homes_dir().parent().map(std::fs::remove_dir);
    }
    Ok(())
}

/// Links are removed as links, so nothing they lead to is touched.
fn remove_home(home: &Path) -> std::io::Result<()> {
    for entry in std::fs::read_dir(home)?.flatten() {
        let path = entry.path();
        if pointer::target(&path).is_some() {
            std::fs::remove_dir(&path).or_else(|_| std::fs::remove_file(&path))?;
        }
    }
    std::fs::remove_dir_all(home)
}

/// Bring back logins whose folders are unlinked and whose chats have closed.
pub fn tidy() {
    if !homes_dir().exists() {
        return;
    }
    let done = (|| -> Result<(), SwitchError> {
        let _lock = crate::locking::acquire_or_err(
            switcher::vault_lock_path(),
            crate::locking::DEFAULT_TIMEOUT,
        )?;
        let links = read_links()?;
        hand_on_all();
        drop_pointers(|open| !open.folders.iter().any(|folder| Path::new(folder).exists()));
        point_all(&std::fs::read_to_string(homes_dir().join("links.tsv")).unwrap_or_default())?;
        move_out_unused(&links);
        Ok(())
    })();
    if let Err(error) = done {
        log::warn!("could not look at linked accounts: {error}");
    }
}

/// What was added to the normal Claude folder since: skills, workflows, servers.
fn hand_on_all() {
    for home in homes() {
        if let Err(error) = share(&home) {
            log::warn!("could not share the Claude folder with a linked account: {error}");
        }
        if home.join(MARKER).exists() {
            if let Err(error) = crate::linked_settings::hand_on(&home) {
                log::warn!("a linked account has no new MCP servers yet: {error}");
            }
        }
    }
}

/// Vault to home. The marker is what makes the home count, so stopping halfway
/// leaves the account as it was.
fn move_in(num: &str, email: &str) -> Result<(), SwitchError> {
    let mut store = CredentialStore::new(GuiStoreHost);
    let login = store.read_account_credentials_checked(num, email)?;
    if login.is_empty() {
        return Err(SwitchError::NoStoredCredentials(num.to_string()));
    }
    let home = home_path(num, email);
    std::fs::create_dir_all(&home)?;
    private(&home)?;
    share(&home)?;

    let saved = switcher::read_account_config(num, email)
        .ok_or_else(|| SwitchError::NoStoredConfig(num.to_string()))?;
    let named = serde_json::from_str::<Value>(&saved)?
        .get("oauthAccount")
        .cloned()
        .ok_or_else(|| SwitchError::InvalidBackupConfig(num.to_string()))?;
    // Linked before: keep what was set up there, such as its MCP servers.
    let text = std::fs::read_to_string(home.join(".claude.json"))
        .or_else(|_| std::fs::read_to_string(paths::global_config_path()))?;
    let mut config: Map<String, Value> = serde_json::from_str(&text)?;
    config.insert("oauthAccount".into(), named);
    config.insert("hasCompletedOnboarding".into(), Value::Bool(true));
    config.shift_remove("primaryApiKey");
    let body = serde_json::to_string_pretty(&Value::Object(config))?;
    switcher::atomic_write(&home.join(".claude.json"), body.as_bytes())?;

    let moved = credentials::write_home_login(&home, &login).is_ok()
        && matches!(credentials::read_home_login(&home), Ok(Some(there)) if there == login)
        && switcher::atomic_write(&home.join(MARKER), b"1").is_ok();
    if !moved {
        let _ = std::fs::remove_file(home.join(MARKER));
        credentials::delete_home_login(&home);
        return Err(SwitchError::InvalidInput(
            "the sign-in could not be moved; nothing was linked".into(),
        ));
    }
    store.delete_vault_credentials(num, email);
    if let Err(error) = crate::linked_settings::hand_on(&home) {
        log::warn!("a linked account has no new MCP servers yet: {error}");
    }
    Ok(())
}

fn move_out_unused(links: &[Link]) {
    let accounts = switcher::read_accounts().unwrap_or_default();
    for account in accounts.iter().filter(|account| account.linked) {
        if links.iter().any(|link| link.account == account.number) {
            continue;
        }
        let num = account.number.to_string();
        let home = home_path(&num, &account.email);
        if has_open_chat(&home) {
            continue;
        }
        if let Err(error) = move_out(&num, account, &home) {
            log::warn!("account {num} is still linked: {error}");
        }
    }
}

/// Home to vault: saved and read back before the home stops counting. The rest
/// of the home stays: it can hold rewind history, plugins and MCP servers.
fn move_out(num: &str, account: &Account, home: &Path) -> Result<(), SwitchError> {
    let email = account.email.as_str();
    let mut store = CredentialStore::new(GuiStoreHost);
    if let Some(login) = credentials::read_home_login(home)? {
        if !holds_own_login(home, account) {
            return Err(SwitchError::InvalidInput(
                "another account was signed in there".into(),
            ));
        }
        store.write_vault_credentials(num, email, &login)?;
        if store.read_vault_credentials(num, email) != login {
            return Err(SwitchError::InvalidInput(
                "its sign-in could not be saved back".into(),
            ));
        }
    } else {
        // Signed out in that folder: an older copy must not come back.
        store.delete_vault_credentials(num, email);
    }
    std::fs::remove_file(home.join(MARKER))?;
    credentials::delete_home_login(home);
    Ok(())
}

/// Whether the home is still signed in to its own account: someone may have
/// signed in to another one there.
pub fn holds_own_login(home: &Path, account: &Account) -> bool {
    let config = std::fs::read_to_string(home.join(".claude.json"))
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .unwrap_or_default();
    let named = |key: &str| {
        let value = config.pointer(key).and_then(Value::as_str);
        value.unwrap_or_default().trim().to_ascii_lowercase()
    };
    let known = account.organization_uuid.as_deref().unwrap_or_default();
    let (known, org) = (
        known.trim().to_ascii_lowercase(),
        named("/oauthAccount/organizationUuid"),
    );
    named("/oauthAccount/emailAddress") == account.email.trim().to_ascii_lowercase()
        && (known.is_empty() || org.is_empty() || known == org)
}

/// Hold Claude's own renewal locks for this home, so a chat that starts now
/// waits and then reads the new login. `None` when a chat is already open.
pub fn hold_for_renewal(
    home: &Path,
    timeout: std::time::Duration,
) -> Result<Option<Box<dyn Send>>, String> {
    if has_open_chat(home) {
        return Ok(None);
    }
    let locks = crate::claude_locks::acquire_home_locks(home, timeout)
        .map_err(|error| error.to_string())?;
    Ok((!has_open_chat(home)).then(|| Box::new(locks) as Box<dyn Send>))
}

/// Whether a chat uses the login in this home. A file that can't be read counts
/// as yes. A chat whose folder's pointer moved away no longer does.
pub fn has_open_chat(home: &Path) -> bool {
    let mut elsewhere = Vec::new();
    for open in open_folders() {
        let (used, chats) = open.chats();
        if pointer::target(&open.now()).as_deref() == Some(home) {
            if used {
                return true;
            }
        } else {
            elsewhere.extend(chats);
        }
    }
    let entries = match std::fs::read_dir(home.join("sessions")) {
        Ok(entries) => entries,
        Err(error) => return error.kind() != std::io::ErrorKind::NotFound,
    };
    entries
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.extension().is_some_and(|ext| ext == "json"))
        .filter(|path| {
            let pid = path
                .file_stem()
                .and_then(|name| name.to_str()?.parse().ok());
            !pid.is_some_and(|pid: u32| elsewhere.contains(&pid))
        })
        .any(|path| crate::folders::session_is_open(&path).unwrap_or(true))
}

/// The process ids of open chats that follow when their folder is linked.
pub fn following() -> Vec<u32> {
    let chats = open_folders().into_iter().flat_map(|open| open.chats().1);
    chats.collect()
}

fn open_dir() -> PathBuf {
    homes_dir().join("open")
}

/// A folder that chats were started in: its pointer, and one file per chat.
struct Open {
    dir: PathBuf,
    /// The folder, then the main folder if it is a git copy.
    folders: Vec<String>,
}

fn open_folders() -> Vec<Open> {
    let entries = std::fs::read_dir(open_dir()).into_iter().flatten();
    entries
        .flatten()
        .filter_map(|entry| {
            let dir = entry.path();
            let text = std::fs::read_to_string(dir.join("folder")).ok()?;
            let folders = text.lines().map(str::to_string).collect();
            Some(Open { dir, folders })
        })
        .collect()
}

impl Open {
    fn now(&self) -> PathBuf {
        self.dir.join("now")
    }

    /// Whether anything uses the pointer, and which chats do. Clears the files
    /// of chats that were ended the hard way.
    fn chats(&self) -> (bool, Vec<u32>) {
        let mut used = false;
        let mut chats = Vec::new();
        for entry in std::fs::read_dir(&self.dir).into_iter().flatten().flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name == "folder" || name == "now" || !is_live(&entry.path(), &name) {
                continue;
            }
            used = true;
            chats.extend(name.parse::<u32>());
        }
        (used, chats)
    }
}

/// The launcher holds its file open, so Windows refuses to delete a live one.
#[cfg(windows)]
fn is_live(file: &Path, _name: &str) -> bool {
    std::fs::remove_file(file).is_err()
}

/// The file is named after the chat's process and written just before it starts.
#[cfg(not(windows))]
fn is_live(file: &Path, name: &str) -> bool {
    let written = std::fs::metadata(file).and_then(|found| found.modified());
    let live = match (name.parse::<u32>(), written) {
        (Ok(pid), Ok(at)) => crate::folders::is_running(pid, at.into()),
        _ => false,
    };
    if !live {
        let _ = std::fs::remove_file(file);
    }
    live
}

/// Take away pointers no chat has open. The others stay after the last chat has
/// closed, because a background agent may still use them.
fn drop_pointers(unwanted: impl Fn(&Open) -> bool) {
    for open in open_folders() {
        if !open.chats().0 && unwanted(&open) {
            let now = open.now();
            let _ = std::fs::remove_dir(&now).or_else(|_| std::fs::remove_file(&now));
            let _ = std::fs::remove_file(open.dir.join("folder"));
            let _ = std::fs::remove_dir(&open.dir);
        }
    }
}

/// Point every folder chats were started in at the login it should use now. Claude
/// saves a renewed login through the pointer, so its own renewal locks are held
/// while one moves; a chat then reads the new login with its next message.
fn point_all(rows: &str) -> Result<(), SwitchError> {
    let wait = std::time::Duration::from_secs(9);
    let lock = |home: &Path| {
        crate::claude_locks::acquire_home_locks(home, wait).map_err(|_| {
            SwitchError::InvalidInput(
                "Claude is renewing a sign-in right now; try again in a moment".into(),
            )
        })
    };
    for open in open_folders() {
        let now = open.now();
        let wanted = linked_home(rows, &open.folders).unwrap_or_else(paths::claude_config_home);
        let current = pointer::target(&now);
        if current.as_deref() == Some(wanted.as_path()) {
            continue;
        }
        let from = current.filter(|home| home.is_dir());
        let _from = from.as_deref().map(lock).transpose()?;
        let _to = lock(&wanted)?;
        if let Some(from) = &from {
            bring_plans(from, &wanted, Some(WEEK));
        }
        pointer::set(&now, &wanted)?;
        log::info!(
            "an open folder now uses {}",
            if rows.is_empty() {
                "the normal account"
            } else {
                "its account"
            }
        );
    }
    Ok(())
}

/// The home for these folders, as the launcher picks it: the deepest linked
/// folder comes first in the list.
fn linked_home(rows: &str, folders: &[String]) -> Option<PathBuf> {
    let slash = std::path::MAIN_SEPARATOR;
    folders.iter().find_map(|place| {
        let place = format!("{place}{slash}");
        rows.lines().find_map(|row| {
            let (folder, rest) = row.split_once('\t')?;
            let folder = format!("{}{slash}", folder.trim_end_matches(slash));
            place
                .starts_with(&folder)
                .then(|| rest.split('\t').next().unwrap_or(rest).into())
        })
    })
}

/// With `CLAUDE_CONFIG_DIR` set, Claude Code looks for `.claude.json` inside that
/// folder, so the normal Claude folder gets a link to the real one. `false` when
/// that isn't possible: chats in folders that aren't linked then start as ever.
fn share_name(may_ask: bool) -> bool {
    let (link, real) = (
        paths::claude_config_home().join(".claude.json"),
        paths::global_config_path(),
    );
    if real.parent() == link.parent() {
        return true;
    }
    if std::fs::symlink_metadata(&link).is_ok() {
        return names_the_same(&link, &real);
    }
    if !real.is_file() {
        return false;
    }
    #[cfg(unix)]
    let made = std::os::unix::fs::symlink(&real, &link).is_ok();
    #[cfg(windows)]
    let made = std::os::windows::fs::symlink_file(&real, &link).is_ok()
        || (may_ask && ask_for_files(Some((real.clone(), link.clone()))));
    #[cfg(not(windows))]
    let _ = may_ask;
    if !made {
        log::warn!("open chats can't follow a link here: the settings link was not made");
    }
    made
}

/// The settings files that are only copies in a linked account, because Windows
/// wouldn't let the app link them: the real one, then the copy.
#[cfg(windows)]
fn copies() -> Vec<(PathBuf, PathBuf)> {
    let lists = homes()
        .into_iter()
        .filter_map(|home| std::fs::read_to_string(home.join(".cc-logins-copies")).ok());
    let mut found = Vec::new();
    for list in lists {
        let pairs = list.lines().filter_map(|line| line.split_once('\t'));
        found.extend(pairs.map(|(from, to)| (PathBuf::from(from), PathBuf::from(to))));
    }
    found.retain(|(from, to)| {
        from.is_file() && std::fs::symlink_metadata(to).is_ok_and(|at| !at.file_type().is_symlink())
    });
    found
}

/// Windows asks for permission once, for every file link that is missing. Links
/// for copies are made beside them first, so a No leaves everything as it is.
#[cfg(windows)]
fn ask_for_files(name: Option<(PathBuf, PathBuf)>) -> bool {
    let beside = |copy: &Path| copy.with_extension("cc-logins-link");
    let copies = copies();
    let mut pairs: Vec<_> = name.iter().cloned().collect();
    pairs.extend(
        copies
            .iter()
            .map(|(real, copy)| (real.clone(), beside(copy))),
    );
    let made = crate::windows_launcher::ask_for_links(&pairs);
    for (_, copy) in &copies {
        // The list of copies can stay: the launcher skips what is a link now.
        let _ = std::fs::rename(beside(copy), copy);
    }
    made && name.is_none_or(|(_, link)| std::fs::symlink_metadata(link).is_ok())
}

fn names_the_same(link: &Path, real: &Path) -> bool {
    let is_link = std::fs::symlink_metadata(link).is_ok_and(|found| found.file_type().is_symlink());
    is_link
        && matches!((std::fs::canonicalize(link), std::fs::canonicalize(real)), (Ok(a), Ok(b)) if a == b)
}

fn unshare_name() {
    let link = paths::claude_config_home().join(".claude.json");
    if names_the_same(&link, &paths::global_config_path()) {
        let _ = std::fs::remove_file(link);
    }
}

const WEEK: std::time::Duration = std::time::Duration::from_secs(7 * 86_400);

/// Plans go along when a chat changes account: the ones of late, or all of them.
fn bring_plans(from: &Path, to: &Path, of_late: Option<std::time::Duration>) {
    let (from, to) = (from.join(PLANS), to.join(PLANS));
    let written = |path: &Path| {
        std::fs::metadata(path)
            .and_then(|found| found.modified())
            .ok()
    };
    let since = of_late.map(|time| std::time::SystemTime::now() - time);
    for entry in std::fs::read_dir(&from).into_iter().flatten().flatten() {
        let (plan, there) = (entry.path(), to.join(entry.file_name()));
        if plan.is_file() && written(&plan) > since && written(&plan) > written(&there) {
            let _ = std::fs::create_dir_all(&to);
            let _ = std::fs::copy(&plan, &there);
        }
    }
}

/// The account's own plans folder. Before 0.6.1 it was a link like the others.
fn own_plans(home: &Path) -> std::io::Result<()> {
    let plans = home.join(PLANS);
    if pointer::target(&plans).is_some() {
        std::fs::remove_dir(&plans).or_else(|_| std::fs::remove_file(&plans))?;
        bring_plans(&paths::claude_config_home(), home, Some(WEEK));
    }
    std::fs::create_dir_all(&plans)
}

/// Something a linked chat made before there was one to share, such as its first
/// saved workflow, moves to the normal Claude folder. A folder moves whole or not.
fn adopt(from: &Path, to: &Path) {
    let is_real = std::fs::symlink_metadata(to).is_ok_and(|found| !found.file_type().is_symlink());
    if !is_real || pointer::target(to).is_some() {
        return;
    }
    if !from.exists() {
        let _ = std::fs::rename(to, from);
    } else if from.is_dir() && to.is_dir() {
        let entries = || std::fs::read_dir(to).into_iter().flatten().flatten();
        if entries().any(|entry| from.join(entry.file_name()).exists()) {
            return;
        }
        for entry in entries() {
            let _ = std::fs::rename(entry.path(), from.join(entry.file_name()));
        }
        // Only goes when it is empty.
        let _ = std::fs::remove_dir(to);
    }
}

/// What only this home has goes to the normal Claude folder before the home is
/// deleted. Of a plan that is in both, the newer one stays.
fn bring_all(home: &Path) -> std::io::Result<()> {
    let base = paths::claude_config_home();
    bring_plans(home, &base, None);
    for name in SHARED_DIRS {
        bring_missing(&home.join(name), &base.join(name))?;
    }
    let (typed, history) = (home.join("history.jsonl"), base.join("history.jsonl"));
    if typed.is_file() && !std::fs::symlink_metadata(&typed)?.file_type().is_symlink() {
        use std::io::Write;
        let text = std::fs::read(&typed)?;
        let mut file = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&history)?;
        file.write_all(&text)?;
    }
    Ok(())
}

fn bring_missing(from: &Path, to: &Path) -> std::io::Result<()> {
    let Ok(found) = std::fs::symlink_metadata(from) else {
        return Ok(());
    };
    if found.file_type().is_symlink() || pointer::target(from).is_some() {
        return Ok(());
    }
    if found.is_dir() {
        std::fs::create_dir_all(to)?;
        for entry in std::fs::read_dir(from)?.flatten() {
            bring_missing(&entry.path(), &to.join(entry.file_name()))?;
        }
    } else if !to.exists() {
        std::fs::copy(from, to)?;
    }
    Ok(())
}

/// Settings, skills, chats and history are the ones in the normal Claude
/// folder, so a linked folder feels the same.
#[cfg(unix)]
fn share(home: &Path) -> std::io::Result<()> {
    let base = paths::claude_config_home();
    std::fs::create_dir_all(base.join("projects"))?;
    own_plans(home)?;
    for name in SHARED_DIRS.iter().chain(&SHARED_FILES) {
        let (from, to) = (base.join(name), home.join(name));
        adopt(&from, &to);
        if from.exists() && std::fs::symlink_metadata(&to).is_err() {
            std::os::unix::fs::symlink(&from, &to)?;
        }
    }
    Ok(())
}

/// Folders are junctions, which any user may make. Files need Developer Mode
/// to be linked; without it the launcher copies them at each start, except the
/// prompt history, which would lose what was typed here.
#[cfg(windows)]
fn share(home: &Path) -> std::io::Result<()> {
    let base = paths::claude_config_home();
    std::fs::create_dir_all(base.join("projects"))?;
    own_plans(home)?;
    let mut copies = String::new();
    let copied = std::fs::read_to_string(home.join(".cc-logins-copies")).unwrap_or_default();
    for name in SHARED_DIRS.iter().chain(&SHARED_FILES) {
        let (from, to) = (base.join(name), home.join(name));
        // A copy of ours is no file of the user's: the real one may be deleted.
        if !copied
            .lines()
            .any(|line| line.ends_with(&format!("\t{}", to.display())))
        {
            adopt(&from, &to);
        }
        if !from.exists() || std::fs::symlink_metadata(&to).is_ok() {
            continue;
        }
        if from.is_dir() {
            junction(&from, &to)?;
        } else if std::os::windows::fs::symlink_file(&from, &to).is_err()
            && *name != "history.jsonl"
        {
            std::fs::copy(&from, &to)?;
            copies += &format!("{}\t{}\n", from.display(), to.display());
        }
    }
    if !copies.is_empty() {
        let list = home.join(".cc-logins-copies");
        let before = std::fs::read_to_string(&list).unwrap_or_default();
        std::fs::write(&list, before + &copies)?;
    }
    Ok(())
}

/// `mklink` gets both paths from the environment, so no character in them can
/// change the command.
#[cfg(windows)]
fn junction(from: &Path, to: &Path) -> std::io::Result<()> {
    use std::os::windows::process::CommandExt;
    let done = std::process::Command::new("cmd.exe")
        .raw_arg("/d /c mklink /J \"%CC_LOGINS_TO%\" \"%CC_LOGINS_FROM%\"")
        .env("CC_LOGINS_TO", to)
        .env("CC_LOGINS_FROM", from)
        .creation_flags(crate::claude_cli::CREATE_NO_WINDOW)
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()?;
    if done.success() {
        Ok(())
    } else {
        Err(std::io::Error::other(
            "Windows could not link the shared folders",
        ))
    }
}

#[cfg(not(any(unix, windows)))]
fn share(_home: &Path) -> std::io::Result<()> {
    Err(std::io::ErrorKind::Unsupported.into())
}

/// Why linked folders don't work everywhere on this computer, if so.
pub fn problem(links: &[Link]) -> Option<String> {
    #[cfg(windows)]
    if !links.is_empty() {
        return crate::windows_launcher::problem();
    }
    let _ = links;
    None
}

/// At start, for whoever linked a folder before: this version's launcher in the
/// right place, and pointers and shared folders as they should be.
pub fn refresh() {
    if !homes_dir().exists() {
        return;
    }
    let links = read_links().unwrap_or_default();
    #[cfg(windows)]
    if !links.is_empty() || crate::windows_launcher::is_installed(&homes_dir()) {
        if let Err(error) = crate::windows_launcher::install(&homes_dir()) {
            log::warn!("could not refresh the launcher for linked folders: {error}");
        }
        // 0.6.0 put a line in .bashrc; Git Bash finds the launcher by itself now.
        let _ = set_shell_line(false);
        let _ = std::fs::remove_file(homes_dir().join("claude.sh"));
        share_name(false);
    }
    #[cfg(unix)]
    if !links.is_empty() {
        share_name(false);
        if let Err(error) = write_shell_script() {
            log::warn!("could not refresh the shell script for linked folders: {error}");
        }
    }
    tidy();
}

#[cfg(unix)]
fn private(dir: &Path) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))
}

#[cfg(not(unix))]
fn private(_dir: &Path) -> std::io::Result<()> {
    Ok(())
}

/// The list, the lookup table the shell reads, and the shell line itself.
fn save(links: &[Link]) -> Result<String, SwitchError> {
    std::fs::create_dir_all(homes_dir())?;
    let accounts = switcher::read_accounts()?;
    let mut rows: Vec<String> = Vec::new();
    for link in links {
        let Some(account) = accounts.iter().find(|a| a.number == link.account) else {
            continue;
        };
        let folder = std::fs::canonicalize(&link.folder).unwrap_or_else(|_| link.folder.clone());
        let mut folder = folder.to_string_lossy().into_owned();
        if cfg!(target_os = "macos") {
            folder.make_ascii_lowercase();
        } else if cfg!(windows) {
            folder = folder_key(&folder);
        }
        let name = account.alias.clone();
        let name = name.unwrap_or_else(|| mask_email(&account.email));
        let home = home_path(&account.number.to_string(), &account.email);
        let row = [folder, home.to_string_lossy().into_owned(), name];
        if row.iter().any(|cell| cell.contains(['\t', '\n'])) {
            return Err(SwitchError::InvalidInput(
                "that folder's name can't be linked".into(),
            ));
        }
        rows.push(row.join("\t") + "\n");
    }
    // The shell takes the first match, so the nearest folder comes first.
    rows.sort_by_key(|row| std::cmp::Reverse(row.find('\t')));
    #[cfg(windows)]
    if !links.is_empty() {
        crate::windows_launcher::install(&homes_dir())?;
    }
    #[cfg(unix)]
    if !links.is_empty() {
        write_shell_script()?;
        set_shell_line(true)?;
    }
    let rows = rows.concat();
    switcher::atomic_write(&homes_dir().join("links.tsv"), rows.as_bytes())?;
    let file = LinkFile {
        links: links.to_vec(),
    };
    let body = serde_json::to_string_pretty(&file)?;
    switcher::atomic_write(&links_file(), body.as_bytes())?;
    Ok(rows)
}

#[cfg(unix)]
fn write_shell_script() -> std::io::Result<()> {
    let script = include_str!("claude_launcher.sh").replace("@HOMES@", &shell_quote(&homes_dir()));
    #[cfg(target_os = "macos")]
    {
        use std::os::unix::fs::PermissionsExt;
        let front = homes_dir().join("front");
        std::fs::create_dir_all(&front)?;
        let front = front.join("security");
        std::fs::write(&front, include_str!("keychain_front.sh"))?;
        std::fs::set_permissions(&front, std::fs::Permissions::from_mode(0o755))?;
    }
    switcher::atomic_write(&homes_dir().join("claude.sh"), script.as_bytes())
        .map_err(std::io::Error::other)
}

fn shell_quote(path: &Path) -> String {
    let mut text = path.to_string_lossy().into_owned();
    if cfg!(windows) {
        text = text.replace('\\', "/");
    }
    format!("'{}'", text.replace('\'', r"'\''"))
}

/// One spelling per folder on Windows. Must stay the same as `key` in
/// `launcher/claude.rs`.
fn folder_key(folder: &str) -> String {
    let text = folder.replace('/', "\\");
    let text = text.strip_prefix(r"\\?\").unwrap_or(&text);
    text.trim_end_matches('\\').to_lowercase()
}

/// The user's shell, by name.
fn shell() -> String {
    let set = std::env::var("SHELL").unwrap_or_default();
    match set.rsplit('/').next() {
        Some(name) if !name.is_empty() => name.to_string(),
        _ if cfg!(target_os = "macos") => "zsh".to_string(),
        _ => "bash".to_string(),
    }
}

/// The files a new terminal reads, and which of them to create if missing.
fn start_files() -> Vec<(PathBuf, bool)> {
    let home = paths::home_dir();
    let shell = shell();
    let moved = std::env::var_os("ZDOTDIR").filter(|dir| !dir.is_empty());
    let zsh = moved.map_or_else(|| home.clone(), PathBuf::from);
    let mut files = vec![
        (zsh.join(".zshrc"), shell == "zsh"),
        (
            home.join(".bashrc"),
            // Git Bash finds the launcher without it; the line is only needed
            // where an existing file puts another folder first.
            shell == "bash" && !cfg!(any(windows, target_os = "macos")),
        ),
    ];
    if cfg!(target_os = "macos") {
        // Mac terminals start bash as a login shell, which reads only the first
        // of these. Making a new first one would hide the others.
        let login = [".bash_profile", ".bash_login", ".profile"].map(|name| home.join(name));
        let first = login.iter().find(|path| path.exists());
        if shell == "bash" || first.is_some_and(|path| !path.ends_with(".profile")) {
            files.push((first.unwrap_or(&login[0]).clone(), shell == "bash"));
        }
    }
    files
}

/// Add or remove one line at the end of the shell's start files. Nothing else
/// in them changes, and a symlinked file stays a symlink.
fn set_shell_line(on: bool) -> std::io::Result<()> {
    let script = shell_quote(&homes_dir().join("claude.sh"));
    let line = format!("[ ! -r {script} ] || . {script} {RC_NOTE}\n");
    for (path, create) in start_files() {
        let (path, text) = if std::fs::symlink_metadata(&path).is_ok() {
            let path = std::fs::canonicalize(&path)?;
            let text = std::fs::read_to_string(&path)?;
            (path, text)
        } else if on && create {
            (path, String::new())
        } else {
            continue;
        };
        if on && text.contains(line.as_str()) {
            continue;
        }
        let ours = |row: &&str| row.contains(RC_NOTE) && row.contains(script.as_str());
        let mut wanted: String = text.split_inclusive('\n').filter(|r| !ours(r)).collect();
        if on {
            if !wanted.is_empty() && !wanted.ends_with('\n') {
                wanted.push('\n');
            }
            wanted.push_str(&line);
        }
        if wanted != text {
            // Replaced in one step, so a full disk can't leave it empty.
            crate::durable_fs::stage_sibling(&path, wanted.as_bytes(), Some(mode_of(&path)))?
                .commit()?;
        }
    }
    Ok(())
}

#[cfg(unix)]
fn mode_of(path: &Path) -> u32 {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(path).map_or(0o644, |found| found.permissions().mode() & 0o7777)
}

#[cfg(not(unix))]
fn mode_of(_path: &Path) -> u32 {
    0o644
}
