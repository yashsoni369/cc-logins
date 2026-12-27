//! The folders Claude Code is used in on this computer, for the Folders page.
//!
//! Read-only, and never opens a login. Three places are read:
//!
//! - `projects/*/*.jsonl`: one file per chat; its first lines name the folder.
//! - `.claude.json`'s `projects`: every folder Claude Code was opened in. Chat
//!   files are deleted after a month by default, so this fills in older ones.
//! - `sessions/*.json`: one small file per running Claude Code.
//!
//! Folder paths are private: they are never logged.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::{BufRead, BufReader, Read};
use std::path::{Component, Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use chrono::{DateTime, Duration, Utc};
use serde::Serialize;
use serde_json::Value;

/// How far into a chat file to look for its folder.
const HEAD_BYTES: u64 = 1 << 20;
const RECENT_DAYS: i64 = 7;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Folder {
    /// Absolute path, and the folder's identity.
    pub path: String,
    pub name: String,
    /// The path as shown, with the home folder as `~`.
    pub place: String,
    /// `None` when Claude Code lists the folder but nothing dates it.
    pub last_used: Option<DateTime<Utc>>,
    /// Chats written to in the last 7 days.
    pub recent_chats: u32,
    pub open_chats: u32,
    /// The account this folder always uses.
    pub linked_account: Option<u32>,
    /// A linked folder that was deleted, moved or renamed.
    pub gone: bool,
    /// Git worktrees of this folder that were used; they count as this folder.
    pub copies: u32,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderScan {
    pub folders: Vec<Folder>,
    /// Used once, but not on this computer now (deleted, moved, unplugged).
    pub missing: u32,
    /// Whether folders can be linked to an account on this system.
    pub can_link: bool,
    /// Why linked folders don't work everywhere here, as a sentence.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub link_problem: Option<String>,
}

/// Where to look, and what to leave out.
struct Places {
    config_home: PathBuf,
    global_config: PathBuf,
    home: PathBuf,
    temp: Vec<PathBuf>,
    links: Vec<crate::links::Link>,
    /// The Claude folders of linked accounts, whose chats are open there.
    linked_homes: Vec<PathBuf>,
}

impl Places {
    fn here() -> Self {
        let home = crate::paths::home_dir();
        let mut temp = vec![std::env::temp_dir()];
        if cfg!(windows) {
            // `%TEMP%` can be a short 8.3 name, which chats never use.
            temp.push(home.join("AppData").join("Local").join("Temp"));
        } else {
            temp.extend(
                [
                    "/tmp",
                    "/private/tmp",
                    "/var/folders",
                    "/private/var/folders",
                ]
                .map(PathBuf::from),
            );
        }
        Self {
            config_home: crate::paths::claude_config_home(),
            global_config: crate::paths::global_config_path(),
            home,
            temp,
            links: crate::links::read_links().unwrap_or_else(|error| {
                log::warn!("could not read linked folders: {error}");
                Vec::new()
            }),
            linked_homes: crate::links::homes(),
        }
    }
}

/// The folder each chat file started in. It never changes, so each file is
/// opened once and later scans only look at dates.
type ChatFolders = HashMap<PathBuf, String>;

/// Scan this computer. Blocking; the lock also keeps two scans from overlapping.
pub fn scan() -> FolderScan {
    static SEEN: OnceLock<Mutex<ChatFolders>> = OnceLock::new();
    let mut seen = SEEN
        .get_or_init(Mutex::default)
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    scan_in(&Places::here(), &mut seen, Utc::now())
}

/// One sign that a folder was used.
#[derive(Default)]
struct Trace {
    at: Option<DateTime<Utc>>,
    chat: bool,
    open: bool,
}

#[derive(Default)]
struct Found {
    path: PathBuf,
    last_used: Option<DateTime<Utc>>,
    recent_chats: u32,
    open_chats: u32,
    copies: HashSet<String>,
}

fn scan_in(places: &Places, seen: &mut ChatFolders, now: DateTime<Utc>) -> FolderScan {
    let mut traces = chat_traces(&places.config_home, seen);
    traces.extend(known_traces(&places.global_config));
    traces.extend(open_traces(&places.config_home));
    for home in &places.linked_homes {
        traces.extend(open_traces(home));
    }
    let mut linked: HashMap<String, &crate::links::Link> = places
        .links
        .iter()
        .map(|link| (key(&tidy(&link.folder)), link))
        .collect();

    // Many chats share a folder: resolve each folder on disk once, in a fixed
    // order so a row keeps the same spelling from one scan to the next.
    let mut by_folder: BTreeMap<String, (PathBuf, Vec<Trace>)> = BTreeMap::new();
    for (path, trace) in traces {
        if let Some(path) = usable(&path) {
            let entry = by_folder.entry(key(&path)).or_insert((path, Vec::new()));
            entry.1.push(trace);
        }
    }

    let excluded: Vec<String> = places.temp.iter().map(|p| key(&tidy(p))).collect();
    let config_home = key(&tidy(&places.config_home));
    let home = key(&tidy(&places.home));
    let mut missing = 0;
    let mut found: HashMap<String, Found> = HashMap::new();
    for (folder, (path, traces)) in by_folder {
        let (root, copy) = main_folder(&path, &places.home);
        let root_key = key(&root);
        if root_key == home
            || root.parent().is_none()
            || within(&root_key, &config_home)
            || excluded.iter().any(|temp| within(&root_key, temp))
        {
            continue;
        }
        // A deleted worktree inside a repository was still work on it.
        if !root.is_dir() {
            missing += u32::from(!linked.contains_key(&root_key));
            continue;
        }
        let row = found.entry(root_key).or_insert_with(|| Found {
            path: root,
            ..Found::default()
        });
        if copy {
            row.copies.insert(folder);
        }
        for trace in traces {
            row.last_used = row.last_used.max(trace.at.map(|at| at.min(now)));
            let recent = trace
                .at
                .is_some_and(|at| at >= now - Duration::days(RECENT_DAYS));
            row.recent_chats += u32::from(trace.chat && recent);
            row.open_chats += u32::from(trace.open);
        }
    }

    let mut folders: Vec<Folder> = found
        .into_values()
        .map(|row| Folder {
            name: row
                .path
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default(),
            place: shown(&row.path, &places.home),
            path: row.path.to_string_lossy().into_owned(),
            last_used: row.last_used,
            recent_chats: row.recent_chats,
            open_chats: row.open_chats,
            linked_account: linked.remove(&key(&row.path)).map(|link| link.account),
            gone: false,
            copies: row.copies.len() as u32,
        })
        .collect();
    // A linked folder is always listed, or a deleted one could not be unlinked.
    folders.extend(linked.into_values().map(|link| {
        let name = link.folder.file_name().unwrap_or_default();
        Folder {
            path: link.folder.to_string_lossy().into_owned(),
            name: name.to_string_lossy().into_owned(),
            place: shown(&link.folder, &places.home),
            last_used: None,
            recent_chats: 0,
            open_chats: 0,
            linked_account: Some(link.account),
            gone: !link.folder.is_dir(),
            copies: 0,
        }
    }));
    folders.sort_by(|a, b| {
        (b.open_chats > 0)
            .cmp(&(a.open_chats > 0))
            .then(b.last_used.cmp(&a.last_used))
            .then_with(|| a.path.cmp(&b.path))
    });
    FolderScan {
        folders,
        missing,
        can_link: crate::links::SUPPORTED,
        link_problem: crate::links::problem(&places.links),
    }
}

// ─── the three sources ───────────────────────────────────────────────────────

fn files_in(dir: &Path, extension: &str) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    entries
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.extension().is_some_and(|e| e == extension))
        .collect()
}

fn chat_traces(config_home: &Path, seen: &mut ChatFolders) -> Vec<(String, Trace)> {
    let Ok(projects) = std::fs::read_dir(config_home.join("projects")) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let mut current = ChatFolders::new();
    for file in projects
        .flatten()
        .flat_map(|dir| files_in(&dir.path(), "jsonl"))
    {
        let Some(folder) = seen.remove(&file).or_else(|| chat_folder(&file)) else {
            continue;
        };
        let at = std::fs::metadata(&file)
            .and_then(|meta| meta.modified())
            .ok()
            .map(DateTime::<Utc>::from);
        out.push((
            folder.clone(),
            Trace {
                at,
                chat: true,
                open: false,
            },
        ));
        current.insert(file, folder);
    }
    *seen = current;
    out
}

/// The folder a chat started in: the first `cwd` in its file. A later one can
/// differ, after a `cd` inside the chat.
fn chat_folder(file: &Path) -> Option<String> {
    let mut reader = BufReader::new(std::fs::File::open(file).ok()?.take(HEAD_BYTES));
    let mut line = Vec::new();
    loop {
        line.clear();
        if reader.read_until(b'\n', &mut line).ok()? == 0 {
            return None;
        }
        if !line.windows(5).any(|w| w == b"\"cwd\"") {
            continue;
        }
        let cwd = serde_json::from_slice::<Value>(&line)
            .ok()
            .and_then(|entry| entry.get("cwd")?.as_str().map(str::to_string));
        if cwd.is_some() {
            return cwd;
        }
    }
}

fn read_json(file: &Path) -> Option<Value> {
    serde_json::from_slice(&std::fs::read(file).ok()?).ok()
}

fn millis(value: Option<&Value>) -> Option<DateTime<Utc>> {
    DateTime::from_timestamp_millis(value?.as_i64()?)
}

fn known_traces(global_config: &Path) -> Vec<(String, Trace)> {
    let config = read_json(global_config).unwrap_or_default();
    let Some(projects) = config.get("projects").and_then(Value::as_object) else {
        return Vec::new();
    };
    projects
        .iter()
        .map(|(path, project)| {
            let at = millis(project.get("lastStartTime"));
            (
                path.clone(),
                Trace {
                    at,
                    ..Trace::default()
                },
            )
        })
        .collect()
}

/// Running Claude Codes. Their files outlive a crash, so each one is checked.
fn open_traces(config_home: &Path) -> Vec<(String, Trace)> {
    files_in(&config_home.join("sessions"), "json")
        .iter()
        .filter_map(|file| {
            let session = read_json(file)?;
            let pid = u32::try_from(session.get("pid")?.as_u64()?).ok()?;
            let started = millis(session.get("startedAt"))?;
            let cwd = session.get("cwd")?.as_str()?.to_string();
            is_running(pid, started).then(|| {
                let at = millis(session.get("updatedAt")).or(Some(started));
                (
                    cwd,
                    Trace {
                        at,
                        chat: false,
                        open: true,
                    },
                )
            })
        })
        .collect()
}

/// Whether the chat a session file belongs to is open; `None` if it can't be read.
pub(crate) fn session_is_open(file: &Path) -> Option<bool> {
    let session = read_json(file)?;
    let pid = u32::try_from(session.get("pid")?.as_u64()?).ok()?;
    Some(is_running(pid, millis(session.get("startedAt"))?))
}

/// Whether the process that wrote a session file still runs. One born after the
/// session started is another program that was given the same number.
fn is_running(pid: u32, started: DateTime<Utc>) -> bool {
    born_ms(pid).is_some_and(|born| born <= started.timestamp_millis() + 2_000)
}

/// When a running process started, in Unix milliseconds.
#[cfg(windows)]
fn born_ms(pid: u32) -> Option<i64> {
    use windows_sys::Win32::Foundation::{CloseHandle, FILETIME, STILL_ACTIVE};
    use windows_sys::Win32::System::Threading::{
        GetExitCodeProcess, GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    const ZERO: FILETIME = FILETIME {
        dwLowDateTime: 0,
        dwHighDateTime: 0,
    };
    let (mut born, mut end, mut kernel, mut user) = (ZERO, ZERO, ZERO, ZERO);
    let mut code = 0u32;
    // SAFETY: the handle is checked, used only here, and closed once; every
    // out-pointer is to a live local.
    let read = unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return None;
        }
        let read = GetExitCodeProcess(handle, &mut code) != 0
            && GetProcessTimes(handle, &mut born, &mut end, &mut kernel, &mut user) != 0;
        CloseHandle(handle);
        read
    };
    // FILETIME counts 100 ns steps from 1601.
    let ticks = (i64::from(born.dwHighDateTime) << 32) | i64::from(born.dwLowDateTime);
    (read && code == STILL_ACTIVE as u32).then_some(ticks / 10_000 - 11_644_473_600_000)
}

#[cfg(target_os = "macos")]
fn born_ms(pid: u32) -> Option<i64> {
    let pid = libc::c_int::try_from(pid).ok()?;
    let size = std::mem::size_of::<libc::proc_bsdinfo>() as libc::c_int;
    // SAFETY: `proc_bsdinfo` is plain integers, so zeroed is valid, and the
    // kernel is told its exact size.
    let (read, info) = unsafe {
        let mut info: libc::proc_bsdinfo = std::mem::zeroed();
        let out = std::ptr::from_mut(&mut info).cast();
        let read = libc::proc_pidinfo(pid, libc::PROC_PIDTBSDINFO, 0, out, size);
        (read, info)
    };
    (read == size).then_some(info.pbi_start_tvsec as i64 * 1_000)
}

#[cfg(target_os = "linux")]
fn born_ms(pid: u32) -> Option<i64> {
    let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    // The name in brackets can hold spaces; the start is the 20th field after it.
    let ticks: i64 = stat
        .rsplit_once(')')?
        .1
        .split_whitespace()
        .nth(19)?
        .parse()
        .ok()?;
    let system = std::fs::read_to_string("/proc/stat").ok()?;
    let boot = system
        .lines()
        .find_map(|line| line.strip_prefix("btime "))?;
    // SAFETY: reads one constant.
    let per_second = unsafe { libc::sysconf(libc::_SC_CLK_TCK) } as i64;
    (per_second > 0)
        .then_some(boot.trim().parse::<i64>().ok()? * 1_000 + ticks * 1_000 / per_second)
}

// ─── paths ───────────────────────────────────────────────────────────────────

/// A path worth looking at on disk. Network and WSL paths (`\\server\…`) are
/// left alone: checking one can hang for a while, or start the WSL machine.
fn usable(raw: &str) -> Option<PathBuf> {
    let path = Path::new(raw);
    if !path.is_absolute() || (cfg!(windows) && raw.replace('/', "\\").starts_with("\\\\")) {
        return None;
    }
    Some(tidy(path))
}

/// `path` with one kind of separator and no `.` or `..`, without touching disk.
fn tidy(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for part in path.components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other),
        }
    }
    out
}

/// Two spellings of one folder share a key: letter case does not matter on
/// Windows and macOS.
fn key(path: &Path) -> String {
    let text = path.to_string_lossy();
    if cfg!(any(windows, target_os = "macos")) {
        text.to_lowercase()
    } else {
        text.into_owned()
    }
}

fn within(path: &str, parent: &str) -> bool {
    Path::new(path).starts_with(parent)
}

fn shown(path: &Path, home: &Path) -> String {
    let (full, home) = (path.to_string_lossy(), tidy(home));
    if within(&key(path), &key(&home)) {
        if let Some(rest) = full.get(home.to_string_lossy().len()..) {
            return format!("~{rest}");
        }
    }
    full.into_owned()
}

/// The folder a path belongs to, and whether the path is a git worktree of it.
/// Inside a repository that is the repository's main folder, so worktrees and
/// subfolders are one row. A repository at the home folder (dotfiles) is not
/// counted, or it would swallow everything below it.
fn main_folder(path: &Path, home: &Path) -> (PathBuf, bool) {
    let home = key(&tidy(home));
    for dir in path.ancestors() {
        if dir.parent().is_none() || key(dir) == home {
            break;
        }
        let git = dir.join(".git");
        let Ok(meta) = std::fs::metadata(&git) else {
            continue;
        };
        if meta.is_file() && !asks_first(dir, &home) {
            if let Some(main) = worktree_of(&git, dir).filter(|main| main.is_dir()) {
                return (main, true);
            }
        }
        return (dir.to_path_buf(), false);
    }
    (path.to_path_buf(), false)
}

/// The main folder named by a worktree's `.git` file (`gitdir: …`). `None` for
/// a submodule or a worktree of a bare repository, which stand on their own.
fn worktree_of(git_file: &Path, dir: &Path) -> Option<PathBuf> {
    let text = std::fs::read_to_string(git_file).ok()?;
    let target = text.trim().strip_prefix("gitdir:")?.trim();
    // `join` keeps an absolute target as it is.
    let entry = tidy(&dir.join(target));
    let worktrees = entry.parent()?;
    let common = worktrees.parent()?;
    (worktrees.file_name()? == "worktrees" && common.file_name()? == ".git")
        .then(|| common.parent().map(Path::to_path_buf))?
}

/// macOS asks the user before an app may read files here. A scan nobody asked
/// for must not raise that question, so a worktree here stays its own row.
fn asks_first(dir: &Path, home_key: &str) -> bool {
    let dir = key(dir);
    cfg!(target_os = "macos")
        && (within(&dir, "/volumes")
            || [
                "desktop",
                "documents",
                "downloads",
                "library/mobile documents",
                "library/cloudstorage",
            ]
            .iter()
            .any(|place| within(&dir, &format!("{home_key}/{place}"))))
}
