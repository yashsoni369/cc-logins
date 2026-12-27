//! `claude` on Windows, for linked folders: the job `claude_launcher.sh` does
//! on Mac and Linux. Reads `links.tsv` next to its own folder, picks the
//! account for the folder it was started in, and runs the real Claude Code.
//!
//! Compiled by `build.rs` and carried inside the app, so it uses `std` only.
//! When anything here is missing or unreadable, plain Claude Code starts.

use std::env;
use std::ffi::{c_void, OsString};
use std::fs;
use std::os::windows::io::AsRawHandle;
use std::path::{Path, PathBuf};
use std::process::{exit, Command};

/// Set in linked folders only to the account's own; a key would win over it.
const KEYS: [&str; 3] = [
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "CLAUDE_CODE_OAUTH_TOKEN",
];
const DEPTH: &str = "CC_LOGINS_LAUNCHER_DEPTH";

fn main() {
    let args: Vec<OsString> = env::args_os().skip(1).collect();
    let me = env::current_exe().unwrap_or_default();
    // Two launchers that find each other would otherwise start forever.
    let depth: u32 = env::var(DEPTH)
        .ok()
        .and_then(|text| text.parse().ok())
        .unwrap_or(0);
    let real = if depth < 20 { real_claude(&me) } else { None };
    let Some(real) = real else {
        eprintln!("CC Logins: can't find Claude Code on this computer.");
        exit(127);
    };

    let mut command = Command::new(&real);
    command.args(args).env(DEPTH, (depth + 1).to_string());
    let own_folder = env::var_os("CLAUDE_CONFIG_DIR").is_some_and(|dir| !dir.is_empty());
    if let Some(link) = (!own_folder).then(|| link_here(&me)).flatten() {
        if !link.home.join(".cc-logins-home").exists() {
            eprintln!(
                "CC Logins: this folder is linked to {}, but that sign-in is missing. Open CC Logins.",
                link.name
            );
            exit(1);
        }
        eprintln!("CC Logins: using {} in this folder", link.name);
        refresh_copies(&link.home);
        for key in KEYS {
            command.env_remove(key);
        }
        command.env("CLAUDE_CONFIG_DIR", &link.home);
    }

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
    exit(child.wait().ok().and_then(|status| status.code()).unwrap_or(1));
}

struct Link {
    home: PathBuf,
    name: String,
}

/// The link for the current folder, or for the main folder of its git copy.
/// The list has the deepest folder first.
fn link_here(me: &Path) -> Option<Link> {
    let list = fs::read_to_string(me.parent()?.parent()?.join("links.tsv")).ok()?;
    let here = env::current_dir().ok()?;
    let main = main_folder(&here);
    [Some(here), main].into_iter().flatten().find_map(|place| {
        let place = key(&place) + "\\";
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
            let _ = fs::copy(from, to);
        }
    }
}

/// The next `claude` on `PATH` after this one, or the official install.
fn real_claude(me: &Path) -> Option<PathBuf> {
    let mine = key(me.parent()?);
    let path = env::var_os("PATH").unwrap_or_default();
    let official = env::var_os("USERPROFILE").map(|home| Path::new(&home).join(r".local\bin"));
    env::split_paths(&path)
        .chain(official)
        .filter(|dir| dir.is_absolute() && key(dir) != mine)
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
    fn SetConsoleCtrlHandler(handler: Option<unsafe extern "system" fn(u32) -> i32>, add: i32) -> i32;
    fn CreateJobObjectW(security: *const c_void, name: *const u16) -> *mut c_void;
    fn SetInformationJobObject(job: *mut c_void, class: i32, info: *const c_void, size: u32) -> i32;
    fn AssignProcessToJobObject(job: *mut c_void, process: *mut c_void) -> i32;
}
