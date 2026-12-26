//! Folders that always use one account.
//!
//! A linked account's login moves out of the vault into that account's own
//! Claude folder (its "home"), so one login is never in two places: renewing
//! one copy can sign the other out. While it is there only Claude renews it.
//! A `claude` function in the shell reads the list and starts Claude with
//! `CLAUDE_CONFIG_DIR` set to that home.
//!
//! Modelled on `cswap run` / `cswap map` from **claude-swap** (MIT License).

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::credentials::{self, CredentialStore};
use crate::model::{mask_email, AccountKind};
use crate::paths;
use crate::switcher::{self, GuiStoreHost, SwitchError};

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

fn homes_dir() -> PathBuf {
    paths::backup_root().join("homes")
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
    if !cfg!(unix) {
        return Err(SwitchError::InvalidInput(
            "linking folders works on Mac and Linux only for now".into(),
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
    let text = std::fs::read_to_string(paths::global_config_path())?;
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
        if let Err(error) = move_out(&num, &account.email, &home) {
            log::warn!("account {num} is still linked: {error}");
        }
    }
}

/// Home to vault: saved and read back before the home stops counting.
fn move_out(num: &str, email: &str, home: &Path) -> Result<(), SwitchError> {
    let mut store = CredentialStore::new(GuiStoreHost);
    // Nothing there means the user signed out in that folder.
    if let Some(login) = credentials::read_home_login(home)? {
        let text = std::fs::read_to_string(home.join(".claude.json"))?;
        let config: Value = serde_json::from_str(&text)?;
        let named = config.pointer("/oauthAccount/emailAddress");
        if !named
            .and_then(Value::as_str)
            .is_some_and(|named| named.trim().eq_ignore_ascii_case(email.trim()))
        {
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
    }
    std::fs::remove_file(home.join(MARKER))?;
    credentials::delete_home_login(home);
    // Only links to the shared chats, never the chats themselves.
    if home.join("projects").is_symlink() {
        std::fs::remove_dir_all(home)?;
    }
    Ok(())
}

/// Whether Claude runs in this home. A file that can't be read counts as yes.
fn has_open_chat(home: &Path) -> bool {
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

#[cfg(not(unix))]
fn share(_home: &Path) -> std::io::Result<()> {
    let _ = (SHARED_DIRS, SHARED_FILES);
    Err(std::io::ErrorKind::Unsupported.into())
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
    let mut sorted: Vec<&Link> = links.iter().collect();
    sorted.sort_by_key(|link| std::cmp::Reverse(link.folder.as_os_str().len()));
    for link in sorted {
        let Some(account) = accounts.iter().find(|a| a.number == link.account) else {
            continue;
        };
        let folder = std::fs::canonicalize(&link.folder).unwrap_or_else(|_| link.folder.clone());
        let mut folder = folder.to_string_lossy().into_owned();
        if cfg!(target_os = "macos") {
            folder.make_ascii_lowercase();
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
    if !links.is_empty() {
        let script = include_str!("claude_launcher.sh")
            .replace("@LIST@", &shell_quote(&homes_dir().join("links.tsv")));
        switcher::atomic_write(&homes_dir().join("claude.sh"), script.as_bytes())?;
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
    format!("'{}'", path.to_string_lossy().replace('\'', r"'\''"))
}

/// Add or remove one line at the end of the shell's start file. Nothing else
/// in it changes, and a symlinked file stays a symlink.
fn set_shell_line(on: bool) -> std::io::Result<()> {
    let script = shell_quote(&homes_dir().join("claude.sh"));
    let line = format!("[ ! -r {script} ] || . {script} {RC_NOTE}\n");
    let shell = std::env::var("SHELL").unwrap_or_default();
    for (name, file) in [("zsh", ".zshrc"), ("bash", ".bashrc")] {
        // zsh reads its start file from here when this is set.
        let moved = std::env::var_os("ZDOTDIR").filter(|dir| name == "zsh" && !dir.is_empty());
        let path = moved.map_or_else(paths::home_dir, PathBuf::from).join(file);
        let text = match std::fs::read_to_string(&path) {
            Ok(text) => text,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                if !on || !shell.ends_with(name) {
                    continue;
                }
                String::new()
            }
            Err(error) => return Err(error),
        };
        let ours = |row: &&str| row.contains(RC_NOTE) && row.contains(script.as_str());
        let mut wanted: String = text.split_inclusive('\n').filter(|r| !ours(r)).collect();
        if on {
            if text.contains(line.as_str()) {
                continue;
            }
            if !wanted.is_empty() && !wanted.ends_with('\n') {
                wanted.push('\n');
            }
            wanted.push_str(&line);
        }
        if wanted != text {
            std::fs::write(&path, wanted)?;
        }
    }
    Ok(())
}
