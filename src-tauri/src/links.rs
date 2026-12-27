//! Folders that always use one account.
//!
//! A linked account's login moves out of the vault into that account's own
//! Claude folder (its "home"), so one login is never in two places: renewing
//! one copy can sign the other out. While a chat is open there only Claude
//! renews it; otherwise the app does, like any other saved login.
//! A `claude` function in the shell reads the list and starts Claude with
//! `CLAUDE_CONFIG_DIR` set to that home.
//!
//! Modelled on `cswap run` / `cswap map` from **claude-swap** (MIT License).

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::credentials::{self, CredentialStore};
use crate::model::{mask_email, Account, AccountKind};
use crate::paths;
use crate::switcher::{self, GuiStoreHost, SwitchError};

pub const SUPPORTED: bool = cfg!(any(unix, windows));

/// Written last when a home is set up: from then on the login lives there.
const MARKER: &str = ".cc-logins-home";
const RC_NOTE: &str = "# Added by CC Logins for linked folders";
const SHARED_DIRS: [&str; 5] = ["projects", "skills", "commands", "agents", "rules"];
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

/// Every home there is, for finding chats that are open in one.
pub fn homes() -> Vec<PathBuf> {
    let entries = std::fs::read_dir(homes_dir()).into_iter().flatten();
    entries
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.join(MARKER).exists())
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
    if let Some(number) = number {
        if !folder.is_dir() {
            return Err(SwitchError::InvalidInput("that folder is gone".into()));
        }
        if cfg!(unix) && !matches!(shell().as_str(), "zsh" | "bash") {
            return Err(SwitchError::InvalidInput(
                "linking folders needs zsh or bash as your shell for now".into(),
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
        }
        links.push(Link {
            folder: folder.to_path_buf(),
            account: number,
        });
    }
    save(&links)?;
    move_out_unused(&links);
    Ok(())
}

/// Unlink every folder, for the uninstaller.
pub fn unlink_all() {
    let done = (|| -> Result<(), SwitchError> {
        let _lock = crate::locking::acquire_or_err(
            switcher::vault_lock_path(),
            crate::locking::DEFAULT_TIMEOUT,
        )?;
        if !read_links()?.is_empty() {
            save(&[])?;
        }
        move_out_unused(&[]);
        Ok(())
    })();
    if let Err(error) = done {
        eprintln!("CC Logins: could not unlink the folders: {error}");
    }
}

/// Bring back logins whose folders are unlinked and whose chats have closed.
pub fn tidy() {
    if homes().is_empty() {
        return;
    }
    let done = (|| -> Result<(), SwitchError> {
        let _lock = crate::locking::acquire_or_err(
            switcher::vault_lock_path(),
            crate::locking::DEFAULT_TIMEOUT,
        )?;
        move_out_unused(&read_links()?);
        Ok(())
    })();
    if let Err(error) = done {
        log::warn!("could not look at linked accounts: {error}");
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

/// Whether Claude runs in this home. A file that can't be read counts as yes.
pub fn has_open_chat(home: &Path) -> bool {
    let entries = match std::fs::read_dir(home.join("sessions")) {
        Ok(entries) => entries,
        Err(error) => return error.kind() != std::io::ErrorKind::NotFound,
    };
    entries
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.extension().is_some_and(|ext| ext == "json"))
        .any(|path| crate::folders::session_is_open(&path).unwrap_or(true))
}

/// Settings, skills, chats and history are the ones in the normal Claude
/// folder, so a linked folder feels the same. Plugins stay separate.
#[cfg(unix)]
fn share(home: &Path) -> std::io::Result<()> {
    let base = paths::claude_config_home();
    std::fs::create_dir_all(base.join("projects"))?;
    for name in SHARED_DIRS.iter().chain(&SHARED_FILES) {
        let (from, to) = (base.join(name), home.join(name));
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
    let mut copies = String::new();
    for name in SHARED_DIRS.iter().chain(&SHARED_FILES) {
        let (from, to) = (base.join(name), home.join(name));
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

/// Where the Windows launcher lives.
pub fn launcher_dir() -> PathBuf {
    homes_dir().join("bin")
}

/// Why linked folders don't work everywhere on this computer, if so.
pub fn problem(links: &[Link]) -> Option<String> {
    #[cfg(windows)]
    if !links.is_empty() {
        return crate::windows_launcher::problem(&launcher_dir());
    }
    let _ = links;
    None
}

/// After an update: linked folders get this version's launcher.
pub fn refresh_launcher() {
    #[cfg(windows)]
    if read_links().is_ok_and(|links| !links.is_empty()) {
        if let Err(error) = crate::windows_launcher::install(&launcher_dir()) {
            log::warn!("could not refresh the launcher for linked folders: {error}");
        }
    }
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
fn save(links: &[Link]) -> Result<(), SwitchError> {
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
    if !links.is_empty() {
        let script = if cfg!(windows) {
            let program = shell_quote(&launcher_dir().join("claude.exe"));
            format!(
                "# Written by CC Logins, for Git Bash. Other shells find this program by themselves.\nfunction claude {{\n  if [ -x {program} ]; then {program} \"$@\"; else command claude \"$@\"; fi\n}}\n"
            )
        } else {
            include_str!("claude_launcher.sh")
                .replace("@LIST@", &shell_quote(&homes_dir().join("links.tsv")))
        };
        switcher::atomic_write(&homes_dir().join("claude.sh"), script.as_bytes())?;
    }
    #[cfg(windows)]
    if !links.is_empty() {
        crate::windows_launcher::install(&launcher_dir())?;
    } else if launcher_dir().exists() {
        crate::windows_launcher::uninstall(&launcher_dir())?;
    }
    set_shell_line(!links.is_empty())?;
    switcher::atomic_write(&homes_dir().join("links.tsv"), rows.concat().as_bytes())?;
    let file = LinkFile {
        links: links.to_vec(),
    };
    let body = serde_json::to_string_pretty(&file)?;
    switcher::atomic_write(&links_file(), body.as_bytes())?;
    Ok(())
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
