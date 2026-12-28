//! `claude` on Windows, for linked folders. It sits beside the real Claude Code
//! as `claude.com`, which Windows tries before `claude.exe`, so nothing of the
//! user's changes. Every chat reads its login through its folder's pointer
//! (see `pointer.rs`); the app moves the pointer when the folder is linked.
//!
//! Compiled by `build.rs` and carried inside the app, so it uses `std` only.
//! When anything here is missing or unreadable, plain Claude Code starts.

mod pointer;

use std::env;
use std::ffi::{c_void, OsString};
use std::fs::{self, File};
use std::os::windows::fs::OpenOptionsExt;
use std::os::windows::io::AsRawHandle;
use std::path::{Path, PathBuf};
use std::process::{exit, Command};
use std::time::{Duration, Instant};

/// Set in linked folders only to the account's own; a key would win over it.
const KEYS: [&str; 3] = [
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "CLAUDE_CODE_OAUTH_TOKEN",
];
/// Commands that are no chat: in a folder that isn't linked they run as ever.
const NO_CHAT: [&str; 19] = [
    "accept-program",
    "auth",
    "auto-mode",
    "config",
    "doctor",
    "gateway",
    "import",
    "install",
    "plugin",
    "plugins",
    "purge",
    "remote-control",
    "setup-token",
    "ultrareview",
    "uninstall",
    "update",
    "upgrade",
    "--help",
    "--version",
];
/// Background agents outlive the command and share one service per Claude
/// folder, so these get the folder itself, never a pointer.
const BACKGROUND: [&str; 8] = [
    "agents", "attach", "daemon", "kill", "logs", "respawn", "rm", "stop",
];
const DEPTH: &str = "CC_LOGINS_LAUNCHER_DEPTH";

fn main() {
    let args: Vec<OsString> = env::args_os().skip(1).collect();
    let profile = env::var_os("USERPROFILE")
        .map(PathBuf::from)
        .unwrap_or_default();
    let root = profile.join(r".cc-logins\homes");
    // Two launchers that find each other would otherwise start forever.
    let depth: u32 = env::var(DEPTH)
        .ok()
        .and_then(|text| text.parse().ok())
        .unwrap_or(0);
    let real = if depth < 20 {
        real_claude(&root, &profile)
    } else {
        None
    };
    let Some(real) = real else {
        eprintln!("CC Logins: can't find Claude Code on this computer.");
        exit(127);
    };

    let mut command = Command::new(&real);
    command.env(DEPTH, (depth + 1).to_string());
    // Set by a chat of ours that started this one, it says nothing about this
    // folder. Anything else there is the user's own and wins.
    let set = env::var_os("CLAUDE_CONFIG_DIR").filter(|dir| !dir.is_empty());
    let own_folder = set.is_some_and(|dir| !within(&root, Path::new(&dir)));
    if !own_folder {
        command.env_remove("CLAUDE_CONFIG_DIR");
    }
    let is = |words: &[&str]| {
        args.first()
            .is_some_and(|first| words.iter().any(|word| first == word))
    };
    let options = args.iter().take_while(|arg| *arg != "--");
    let background = is(&BACKGROUND)
        || options
            .clone()
            .any(|arg| arg == "--bg" || arg == "--background");
    let chat = !is(&NO_CHAT);
    // MCP servers are kept once, in the normal settings; the app hands them on.
    let mut place = None;
    if !own_folder && !is(&["mcp"]) {
        if background {
            if let Some(home) = home_of_agent(&root, &profile, &args) {
                // The normal folder goes without saying, or it counts as another one.
                if home != profile.join(".claude") {
                    command.env("CLAUDE_CONFIG_DIR", home);
                }
            } else if let Some(link) = link_here(&root) {
                link.must_have_login();
                link.prepare(&mut command);
                command.env("CLAUDE_CONFIG_DIR", &link.home);
            }
        } else {
            place = Place::here(&root, &profile, chat);
        }
    }
    let mut quiet = None;
    if let Some(place) = &place {
        command.env("CLAUDE_CONFIG_DIR", place.config());
        if let Some(link) = &place.link {
            link.prepare(&mut command);
        }
        // A `.cmd` can't be given quotes safely.
        if chat && real.extension().is_some_and(|ending| ending == "exe") {
            quiet = without_questions(&profile.join(".claude"), &place.config(), &args);
        }
    }
    command.args(quiet.as_ref().unwrap_or(&args));

    // Ctrl+C reaches Claude Code too, which handles it itself.
    // SAFETY: the handler touches no state and lives as long as the process.
    unsafe { SetConsoleCtrlHandler(Some(ignore), 1) };
    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(error) => {
            eprintln!("CC Logins: could not start {}: {error}", real.display());
            exit(126);
        }
    };
    end_with_us(&child);
    let marker = place
        .as_ref()
        .and_then(|place| mark(&place.dir, &child.id().to_string()));
    let code = child
        .wait()
        .ok()
        .and_then(|status| status.code())
        .unwrap_or(1);
    drop(marker);
    if let Some(place) = place {
        place.leave(&root, &profile);
    }
    exit(code);
}

struct Link {
    home: PathBuf,
    name: String,
}

impl Link {
    fn must_have_login(&self) {
        if !self.home.join(".cc-logins-home").exists() {
            eprintln!(
                "CC Logins: this folder is linked to {}, but that sign-in is missing. Open CC Logins.",
                self.name
            );
            exit(1);
        }
    }

    fn prepare(&self, command: &mut Command) {
        eprintln!("CC Logins: using {} in this folder", self.name);
        refresh_copies(&self.home);
        for key in KEYS {
            command.env_remove(key);
        }
    }
}

/// This folder, then its main folder if it is in a git repository.
fn folders_here() -> Option<Vec<String>> {
    let here = env::current_dir().ok()?;
    let main = main_folder(&here);
    let folders = [Some(here), main].into_iter().flatten();
    Some(folders.map(|folder| key(&folder)).collect())
}

fn link_here(root: &Path) -> Option<Link> {
    let list = fs::read_to_string(root.join("links.tsv")).ok()?;
    linked(&list, &folders_here()?)
}

/// An agent is found from every folder: by its id, in the Claude folder it is in.
fn home_of_agent(root: &Path, profile: &Path, args: &[OsString]) -> Option<PathBuf> {
    let id = args.get(1).filter(|_| args[0] != "agents" && args[0] != "daemon")?;
    let id = id.to_str().filter(|id| id.chars().all(|c| c.is_ascii_hexdigit()))?;
    let has_it = |home: &PathBuf| !id.is_empty() && home.join("jobs").join(id).is_dir();
    let homes = fs::read_dir(root).ok()?.flatten().map(|entry| entry.path());
    let mut all = std::iter::once(profile.join(".claude")).chain(homes);
    all.find(has_it)
}

/// Compared as text: a pointer resolves to somewhere else.
fn within(root: &Path, dir: &Path) -> bool {
    let plain = |path: &Path| path.to_string_lossy().replace('/', "\\").to_lowercase();
    plain(dir).starts_with(&(plain(root) + "\\"))
}

/// Claude's own name for a project's folder: its path with a dash for all but
/// letters and digits. `None` for one it would shorten.
fn project(folder: &Path) -> Option<String> {
    let path = fs::canonicalize(folder).ok()?;
    let text = path.to_string_lossy().into_owned();
    let plain = |unit: u16| char::from_u32(unit.into()).filter(char::is_ascii_alphanumeric);
    let name: String = text
        .strip_prefix(r"\\?\")
        .unwrap_or(&text)
        .encode_utf16()
        .map(|unit| plain(unit).unwrap_or('-'))
        .collect();
    (name.len() <= 200).then_some(name)
}

/// The shared chats are behind a link, so Claude would ask before it reads its
/// own long outputs and before it saves its own memory. `None`: start as ever.
fn without_questions(normal: &Path, config: &Path, args: &[OsString]) -> Option<Vec<OsString>> {
    let here = env::current_dir().ok()?;
    // Reached through a link of its own, it may go by another name for Claude.
    if key(&here) != here.to_string_lossy().trim_end_matches('\\').to_lowercase() {
        return None;
    }
    let has_git = |dir: &&Path| dir.join(".git").exists();
    let top = main_folder(&here)
        .or_else(|| here.ancestors().find(has_git).map(Path::to_path_buf))
        .unwrap_or_else(|| here.clone());
    let (chats, notes) = (project(&here)?, project(&top)?);
    let slashes = |path: &Path| path.to_string_lossy().replace('\\', "/");
    if [normal, config]
        .iter()
        .any(|path| slashes(path).contains(['"', ',', '(', ')', '*']))
    {
        return None;
    }

    let mut rules = Vec::new();
    for base in [normal, config] {
        // `//c/Users/…` is how a rule names a whole path.
        let base = slashes(&base.join("projects"));
        let base = base[..1].to_lowercase() + base[1..].trim_start_matches(':');
        rules.push(format!("Read(//{base}/{chats}/**)"));
        if notes != chats {
            rules.push(format!("Read(//{base}/{notes}/**)"));
        }
    }
    let mut out: Vec<OsString> = vec![format!("--allowedTools={}", rules.join(",")).into()];
    let settings = [
        normal.join("settings.json"),
        here.join(r".claude\settings.json"),
        here.join(r".claude\settings.local.json"),
        top.join(r".claude\settings.json"),
        top.join(r".claude\settings.local.json"),
    ];
    let own_memory = settings.iter().any(|file| {
        fs::read_to_string(file).is_ok_and(|text| text.contains("autoMemoryDirectory"))
    });
    if own_memory {
        out.extend_from_slice(args);
        return Some(out);
    }

    let memory = slashes(&normal.join("projects").join(&notes).join("memory"));
    let memory = format!("\"autoMemoryDirectory\":\"{memory}\"");
    let mut given = false;
    let mut rest = args.iter();
    while let Some(arg) = rest.next() {
        let text = arg.to_string_lossy();
        let value = match text.strip_prefix("--settings=") {
            Some(value) => Some(value.to_string()),
            None if text == "--settings" => rest.next().map(|v| v.to_string_lossy().into_owned()),
            None => None,
        };
        if let Some(value) = value {
            given = true;
            out.push("--settings".into());
            out.push(joined(&memory, &value).unwrap_or(value).into());
        } else {
            out.push(arg.clone());
            if text == "--" {
                out.extend(rest.by_ref().cloned());
            }
        }
    }
    if !given {
        out.push("--settings".into());
        out.push(format!("{{{memory}}}").into());
        // Options come first: a prompt may follow `--`.
        out.rotate_right(2);
    }
    Some(out)
}

/// Two `--settings` don't add up, so ours goes into the one that was given: a
/// file or the settings themselves. A value of the user's own comes later and wins.
fn joined(memory: &str, value: &str) -> Option<String> {
    let text = if value.trim_start().starts_with('{') {
        value.to_string()
    } else {
        let small = fs::metadata(value).is_ok_and(|file| file.len() < 16_000);
        small.then(|| fs::read_to_string(value).ok()).flatten()?
    };
    let rest = text
        .trim_start_matches('\u{feff}')
        .trim()
        .strip_prefix('{')?;
    Some(match rest.trim() {
        "}" => format!("{{{memory}}}"),
        _ => format!("{{{memory},{rest}"),
    })
}

/// The folder this chat starts in, with its pointer set.
struct Place {
    dir: PathBuf,
    link: Option<Link>,
    /// Held open for as long as this program runs.
    starting: Option<File>,
}

impl Place {
    /// Without a pointer a linked folder still gets its own account, only the
    /// chat can't follow when the link changes.
    fn config(&self) -> PathBuf {
        let now = self.dir.join("now");
        match &self.link {
            Some(link) if pointer::target(&now).as_ref() != Some(&link.home) => link.home.clone(),
            _ => now,
        }
    }

    /// `None` when plain Claude Code should start.
    fn here(root: &Path, profile: &Path, chat: bool) -> Option<Place> {
        let list = root.join("links.tsv");
        let read = || fs::read_to_string(&list).ok();
        let folders = folders_here()?;
        let normal = profile.join(".claude");
        let mut text = read()?;
        let mut link = linked(&text, &folders);
        if link.is_none() && !(chat && name_is_linked(profile, &normal)) {
            return None;
        }

        let dir = root.join("open").join(id(&folders[0]));
        let made = fs::create_dir_all(&dir);
        let starting = mark(&dir, &format!("starting-{}", std::process::id()));
        let written = fs::write(dir.join("folder"), folders.join("\n"));
        if made.is_err() || written.is_err() {
            return link.map(|link| Place {
                dir,
                link: Some(link),
                starting,
            });
        }
        let now = dir.join("now");
        // The list may change meanwhile, and the app moves a pointer that chats
        // are using itself, once none of them is renewing its login.
        let patience = Instant::now() + Duration::from_secs(10);
        loop {
            if let Some(link) = &link {
                link.must_have_login();
            }
            let wanted = link.as_ref().map_or(&normal, |link| &link.home);
            if pointer::target(&now).as_ref() != Some(wanted) {
                if others_here(&dir) && Instant::now() < patience {
                    std::thread::sleep(Duration::from_millis(100));
                } else if pointer::set(&now, wanted).is_err() {
                    return link.map(|link| Place {
                        dir,
                        link: Some(link),
                        starting,
                    });
                }
            }
            let latest = read().unwrap_or_default();
            if latest == text && pointer::target(&now).as_ref() == Some(wanted) {
                return Some(Place {
                    dir,
                    link,
                    starting,
                });
            }
            link = linked(&latest, &folders);
            text = latest;
        }
    }

    /// The pointer stays: a background agent may still use it. Only when the app
    /// was uninstalled meanwhile does the last chat take away what is left of it.
    fn leave(self, root: &Path, profile: &Path) {
        let normal = profile.join(".claude");
        plugins_at_home(&normal, &self.dir.join("now"));
        drop(self.starting);
        let _ = fs::remove_file(self.dir.join(format!("starting-{}", std::process::id())));
        if others_here(&self.dir) || root.join("links.tsv").exists() {
            return;
        }
        let _ = fs::remove_dir(self.dir.join("now"));
        let _ = fs::remove_file(self.dir.join("folder"));
        let _ = fs::remove_dir(&self.dir);
        if fs::remove_dir(root.join("open")).is_err() {
            return;
        }
        if name_is_linked(profile, &normal) {
            let _ = fs::remove_file(normal.join(".claude.json"));
        }
        let _ = fs::remove_dir(root);
        let _ = root.parent().map(fs::remove_dir);
    }
}

/// A file nobody else can delete while this program runs.
fn mark(dir: &Path, name: &str) -> Option<File> {
    let mut options = fs::OpenOptions::new();
    options
        .write(true)
        .create(true)
        .truncate(true)
        .share_mode(0);
    options.open(dir.join(name)).ok()
}

/// Whether another chat uses this folder's pointer. Clears what chats that
/// were ended the hard way left behind.
fn others_here(dir: &Path) -> bool {
    let mine = format!("starting-{}", std::process::id());
    let entries = fs::read_dir(dir).into_iter().flatten().flatten();
    entries
        .filter(|entry| {
            let name = entry.file_name();
            name != "folder" && name != "now" && name != mine.as_str()
        })
        .fold(false, |found, entry| {
            fs::remove_file(entry.path()).is_err() || found
        })
}

/// With `CLAUDE_CONFIG_DIR` set, Claude Code looks for `.claude.json` in that
/// folder. The app keeps a link there to the real one.
fn name_is_linked(profile: &Path, normal: &Path) -> bool {
    let link = normal.join(".claude.json");
    let is_link = fs::symlink_metadata(&link).is_ok_and(|found| found.file_type().is_symlink());
    let real = |path: &Path| fs::canonicalize(path).ok();
    is_link && real(&link).is_some_and(|found| Some(found) == real(&profile.join(".claude.json")))
}

/// A plugin installed in this chat was noted under the pointer's path, which
/// goes away. It is really in the normal Claude folder.
fn plugins_at_home(normal: &Path, now: &Path) {
    let quoted = |path: &Path| path.to_string_lossy().replace('\\', r"\\");
    for name in ["installed_plugins.json", "known_marketplaces.json"] {
        let file = normal.join("plugins").join(name);
        let Ok(text) = fs::read_to_string(&file) else {
            continue;
        };
        let fixed = text.replace(&quoted(now), &quoted(normal));
        if fixed != text {
            let next = file.with_extension("cc-logins-new");
            if fs::write(&next, fixed).is_ok() {
                let _ = fs::rename(&next, &file);
            }
        }
    }
}

/// The link for these folders. The list has the deepest folder first.
fn linked(list: &str, folders: &[String]) -> Option<Link> {
    folders.iter().find_map(|place| {
        let place = format!("{place}\\");
        list.lines().find_map(|line| {
            let mut cells = line.split('\t');
            let (folder, home, name) = (cells.next()?, cells.next()?, cells.next()?);
            place
                .starts_with(&format!("{}\\", folder.trim_end_matches('\\')))
                .then(|| Link {
                    home: home.into(),
                    name: name.to_string(),
                })
        })
    })
}

/// A short name for a folder (FNV-1a).
fn id(folder: &str) -> String {
    let hash = folder
        .bytes()
        .fold(0xcbf2_9ce4_8422_2325_u64, |hash, byte| {
            (hash ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3)
        });
    format!("{hash:016x}")
}

/// One spelling per folder: links resolved, lower case, backslashes. Must stay
/// the same as `links::folder_key`.
fn key(path: &Path) -> String {
    let path = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let text = path.to_string_lossy().replace('/', "\\");
    let text = text.strip_prefix(r"\\?\").unwrap_or(&text);
    text.trim_end_matches('\\').to_lowercase()
}

/// The folder whose `.git` this folder's git copy belongs to.
fn main_folder(here: &Path) -> Option<PathBuf> {
    let top = here.ancestors().find(|dir| dir.join(".git").exists())?;
    let git = top.join(".git");
    if git.is_dir() {
        return Some(top.to_path_buf());
    }
    let text = fs::read_to_string(git).ok()?;
    let entry = top.join(text.trim().strip_prefix("gitdir:")?.trim());
    let worktrees = entry.parent()?;
    let common = worktrees.parent()?;
    (worktrees.file_name()? == "worktrees" && common.file_name()? == ".git")
        .then(|| common.parent().map(Path::to_path_buf))?
}

/// Settings files Windows wouldn't let the app link are copied at each start.
fn refresh_copies(home: &Path) {
    let list = fs::read_to_string(home.join(".cc-logins-copies")).unwrap_or_default();
    for line in list.lines() {
        if let Some((from, to)) = line.split_once('\t') {
            // Linked since: Windows was given permission.
            if fs::symlink_metadata(to).is_ok_and(|found| found.file_type().is_symlink()) {
                continue;
            }
            let _ = fs::copy(from, to);
        }
    }
}

/// The real Claude Code: beside this program, further on in `PATH`, or the
/// official install.
fn real_claude(root: &Path, profile: &Path) -> Option<PathBuf> {
    let beside = env::current_exe()
        .ok()
        .and_then(|me| Some(me.parent()?.to_path_buf()));
    // Where version 0.6.0 kept this program.
    let old = key(&root.join("bin"));
    let path = env::var_os("PATH").unwrap_or_default();
    beside
        .into_iter()
        .chain(env::split_paths(&path))
        .chain([profile.join(r".local\bin")])
        .filter(|dir| dir.is_absolute() && key(dir) != old)
        .find_map(|dir| {
            // npm's `claude.cmd` only starts this program; going through it
            // would limit which arguments work.
            let npm = dir.join(r"node_modules\@anthropic-ai\claude-code\bin\claude.exe");
            let shim = dir.join("claude.cmd");
            let native = dir.join("claude.exe");
            if native.is_file() {
                Some(native)
            } else if shim.is_file() {
                Some(if npm.is_file() { npm } else { shim })
            } else {
                None
            }
        })
}

/// End Claude Code when something ends only this program. What Claude Code
/// itself starts is left alone.
fn end_with_us(child: &std::process::Child) {
    // JOBOBJECT_EXTENDED_LIMIT_INFORMATION, of which only the flags are set.
    #[repr(C, align(8))]
    struct Limits([u8; 144]);
    const KILL_ON_CLOSE: u32 = 0x2000;
    const SILENT_BREAKAWAY: u32 = 0x1000;
    let mut limits = Limits([0; 144]);
    limits.0[16..20].copy_from_slice(&(KILL_ON_CLOSE | SILENT_BREAKAWAY).to_le_bytes());
    // SAFETY: the job stays open until this process ends, on purpose; the
    // struct is the size the call is told.
    unsafe {
        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if !job.is_null() && SetInformationJobObject(job, 9, limits.0.as_ptr().cast(), 144) != 0 {
            AssignProcessToJobObject(job, child.as_raw_handle());
        }
    }
}

unsafe extern "system" fn ignore(_event: u32) -> i32 {
    1
}

#[link(name = "kernel32")]
extern "system" {
    fn SetConsoleCtrlHandler(
        handler: Option<unsafe extern "system" fn(u32) -> i32>,
        add: i32,
    ) -> i32;
    fn CreateJobObjectW(security: *const c_void, name: *const u16) -> *mut c_void;
    fn SetInformationJobObject(job: *mut c_void, class: i32, info: *const c_void, size: u32)
        -> i32;
    fn AssignProcessToJobObject(job: *mut c_void, process: *mut c_void) -> i32;
}
