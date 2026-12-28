//! What linked accounts take over from the normal Claude settings, and what there
//! would win over a link. A key is never returned, logged or shown.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime};

use serde_json::{json, Map, Value};

use crate::paths;

/// Each makes Claude Code use something else than the account signed in.
const KEYS: [&str; 6] = [
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "CLAUDE_CODE_OAUTH_TOKEN",
    "CLAUDE_CODE_USE_BEDROCK",
    "CLAUDE_CODE_USE_VERTEX",
    "CLAUDE_CODE_USE_FOUNDRY",
];
/// The names handed on last time, so a server taken out here goes there too.
const HANDED_ON: &str = ".cc-logins-mcp";

fn read_object(file: &Path) -> Option<Map<String, Value>> {
    let text = std::fs::read_to_string(file).ok()?;
    serde_json::from_str(text.trim_start_matches('\u{feff}')).ok()
}

fn is_set(value: Option<&Value>) -> bool {
    let text = value.and_then(Value::as_str).unwrap_or_default().trim();
    !matches!(text, "" | "0" | "false")
}

fn has_key(settings: &Map<String, Value>) -> bool {
    let env = settings.get("env");
    is_set(settings.get("apiKeyHelper"))
        || KEYS
            .iter()
            .any(|key| is_set(env.and_then(|env| env.get(key))))
}

/// Whether Claude Code uses a key of this folder's own instead of an account.
pub fn folder_has_key(folder: &Path) -> bool {
    let dir = folder.join(".claude");
    ["settings.json", "settings.local.json"]
        .iter()
        .filter_map(|name| read_object(&dir.join(name)))
        .any(|settings| has_key(&settings))
}

/// Why no link can work on this computer, as a sentence.
pub fn blocked() -> Option<String> {
    let managed = if cfg!(windows) {
        r"C:\Program Files\ClaudeCode\managed-settings.json"
    } else if cfg!(target_os = "macos") {
        "/Library/Application Support/ClaudeCode/managed-settings.json"
    } else {
        "/etc/claude-code/managed-settings.json"
    };
    let own = read_object(&paths::claude_config_home().join("settings.json"));
    let managed = read_object(Path::new(managed));
    let all: Vec<_> = own.iter().chain(&managed).collect();
    if all.iter().any(|settings| has_key(settings)) {
        return Some("Claude Code uses an API key on this computer, and that comes before any link. Take the key out of Claude's settings to link folders.".into());
    }
    let folder = |settings: &&Map<String, Value>| {
        is_set(
            settings
                .get("env")
                .and_then(|env| env.get("CLAUDE_CONFIG_DIR")),
        )
    };
    if all.iter().any(folder)
        || std::env::var_os("CLAUDE_CONFIG_DIR").is_some_and(|d| !d.is_empty())
    {
        return Some("CLAUDE_CONFIG_DIR is set on this computer, and that comes before any link. Take it away to link folders.".into());
    }
    None
}

/// Give a linked account the MCP servers and trusted folders of the normal
/// settings. Claude writes this file too, so its own lock is held meanwhile.
pub fn hand_on(home: &Path) -> Result<(), String> {
    static SEEN: OnceLock<Mutex<HashMap<PathBuf, [Option<SystemTime>; 2]>>> = OnceLock::new();
    let (real, file) = (paths::global_config_path(), home.join(".claude.json"));
    let stamps = || {
        [&real, &file].map(|path| {
            std::fs::metadata(path)
                .and_then(|found| found.modified())
                .ok()
        })
    };
    let seen = || {
        let seen = SEEN.get_or_init(Mutex::default).lock();
        seen.unwrap_or_else(|poisoned| poisoned.into_inner())
    };
    if seen().get(home) == Some(&stamps()) {
        return Ok(());
    }
    let normal = read_object(&real).ok_or("the normal settings can't be read")?;
    let _lock = crate::claude_locks::acquire_home_config_lock(home, Duration::from_secs(2))
        .map_err(|error| error.to_string())?;
    let mut own = read_object(&file).ok_or("its settings can't be read")?;
    let names = home.join(HANDED_ON);
    let had = read_object(&names).map(Value::Object).unwrap_or_default();
    let before = own.clone();
    let has = take_over(&normal, &mut own, &had);
    let write = |file: &Path, value: &Value| {
        let text = serde_json::to_string_pretty(value).map_err(|error| error.to_string())?;
        crate::switcher::atomic_write(file, text.as_bytes()).map_err(|error| error.to_string())
    };
    if has != had {
        write(&names, &has)?;
    }
    if own != before {
        write(&file, &Value::Object(own))?;
    }
    seen().insert(home.to_path_buf(), stamps());
    Ok(())
}

/// Returns the names of the servers handed on, per folder.
fn take_over(normal: &Map<String, Value>, own: &mut Map<String, Value>, had: &Value) -> Value {
    let everywhere = servers(normal.get("mcpServers"), own, &had["everywhere"]);
    let mut folders = Map::new();
    let none = Map::new();
    let listed = normal.get("projects").and_then(Value::as_object);
    for (path, entry) in listed.unwrap_or(&none) {
        let trusted = entry["hasTrustDialogAccepted"] == json!(true);
        let has_servers = entry["mcpServers"]
            .as_object()
            .is_some_and(|all| !all.is_empty());
        let had = &had["folders"][path];
        if !trusted && !has_servers && had.is_null() {
            continue;
        }
        let Some(projects) = object(own, "projects") else {
            break;
        };
        let Some(there) = object(projects, path) else {
            continue;
        };
        if trusted {
            there.insert("hasTrustDialogAccepted".into(), json!(true));
        }
        let names = servers(entry.get("mcpServers"), there, had);
        if names != json!([]) {
            folders.insert(path.clone(), names);
        }
    }
    json!({ "everywhere": everywhere, "folders": folders })
}

fn object<'a>(map: &'a mut Map<String, Value>, key: &str) -> Option<&'a mut Map<String, Value>> {
    map.entry(key).or_insert_with(|| json!({})).as_object_mut()
}

/// Servers someone added to the linked account itself are left alone.
fn servers(normal: Option<&Value>, own: &mut Map<String, Value>, had: &Value) -> Value {
    let none = Map::new();
    let normal = normal.and_then(Value::as_object).unwrap_or(&none);
    let had: Vec<&str> = had
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect();
    if normal.is_empty() && had.is_empty() {
        return json!([]);
    }
    if let Some(own) = object(own, "mcpServers") {
        for name in had.iter().filter(|name| !normal.contains_key(**name)) {
            own.shift_remove(*name);
        }
        for (name, server) in normal {
            own.insert(name.clone(), server.clone());
        }
    }
    json!(normal.keys().collect::<Vec<_>>())
}
