//! Puts the small `claude` program that makes linked folders work in front of
//! the real Claude Code, without changing anything of the user's.
//!
//! It goes beside the real `claude.exe` as `claude.com`: in one folder Windows
//! tries `.com` first, in Command Prompt and in PowerShell. Git Bash doesn't
//! know `.com` and gets a short script named `claude`. Neither `Path` nor a
//! start file is touched. What the program does is in `launcher/claude.rs`.

use std::io;
use std::path::{Path, PathBuf};

const PROGRAM: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/claude-launcher.exe"));
const NAME: &str = "claude.com";
/// In both files, so that somebody else's are never replaced or removed.
const OURS: &str = "CC Logins";
const SCRIPT_NAME: &str = "claude";
const SCRIPT: &str = "#!/bin/sh\n# Written by CC Logins, for Git Bash: starts claude.com, which is beside it.\ncase \"$(uname -s)\" in\n  MINGW* | MSYS* | CYGWIN*) exec \"${0%/*}/claude.com\" \"$@\" ;;\nesac\necho \"claude: command not found\" >&2\nexit 127\n";
/// Which folders it was put in, one per line.
const PLACES: &str = "front.txt";

/// Put this version in front of the Claude Code a new terminal finds.
pub fn install(homes: &Path) -> io::Result<()> {
    let Some(dir) = claude_dirs().into_iter().next() else {
        return Err(io::Error::new(
            io::ErrorKind::NotFound,
            "Claude Code was not found on this computer",
        ));
    };
    let program = dir.join(NAME);
    if program.exists() && !is_ours(&program) {
        return Err(io::Error::other(format!(
            "{} belongs to another program",
            program.display()
        )));
    }
    std::fs::create_dir_all(homes)?;
    let mut places = places(homes);
    if !places.contains(&dir) {
        places.push(dir.clone());
        let text: Vec<_> = places.iter().map(|dir| dir.to_string_lossy()).collect();
        std::fs::write(homes.join(PLACES), text.join("\n"))?;
    }
    if std::fs::read(&program).ok().as_deref() != Some(PROGRAM) {
        retire(&program)?;
        std::fs::write(&program, PROGRAM)?;
    }
    let script = dir.join(SCRIPT_NAME);
    if !script.exists() || is_ours(&script) {
        std::fs::write(&script, SCRIPT)?;
    }
    // Claude Code moved, for example from npm to its own installer.
    for old in places.iter().filter(|place| **place != dir) {
        take_away(old)?;
    }
    remove_first_version(homes)
}

/// Where it is now, if it is.
pub fn program(homes: &Path) -> Option<PathBuf> {
    let files = places(homes).into_iter().map(|dir| dir.join(NAME));
    files.rev().find(|file| is_ours(file))
}

pub fn is_installed(homes: &Path) -> bool {
    homes.join(PLACES).exists() || homes.join("bin").exists()
}

/// Take away everything `install` made, here and in version 0.6.0.
pub fn uninstall(homes: &Path) -> io::Result<()> {
    for place in places(homes) {
        take_away(&place)?;
    }
    let _ = std::fs::remove_file(homes.join(PLACES));
    remove_first_version(homes)
}

fn places(homes: &Path) -> Vec<PathBuf> {
    let text = std::fs::read_to_string(homes.join(PLACES)).unwrap_or_default();
    text.lines().map(PathBuf::from).collect()
}

fn take_away(dir: &Path) -> io::Result<()> {
    for name in [NAME, SCRIPT_NAME] {
        let file = dir.join(name);
        if is_ours(&file) {
            retire(&file)?;
        }
    }
    Ok(())
}

fn is_ours(file: &Path) -> bool {
    let bytes = std::fs::read(file).unwrap_or_default();
    bytes
        .windows(OURS.len())
        .any(|part| part == OURS.as_bytes())
}

/// Version 0.6.0 put its folder first in the user's `Path`.
fn remove_first_version(homes: &Path) -> io::Result<()> {
    let dir = homes.join("bin");
    let (path, kind) = win::user_path_raw()?;
    if entries(&path).any(|entry| same(entry, &dir)) {
        let rest = match path.split_once(';') {
            Some((first, rest)) if same(first, &dir) => rest.to_string(),
            _ => {
                let kept: Vec<&str> = path.split(';').filter(|entry| !same(entry, &dir)).collect();
                kept.join(";")
            }
        };
        if rest.is_empty() {
            win::delete_user_path()?;
        } else {
            win::set_user_path(&rest, kind)?;
        }
        win::broadcast_environment_change();
    }
    if dir.exists() {
        for entry in std::fs::read_dir(&dir)?.flatten() {
            retire(&entry.path())?;
        }
        let _ = std::fs::remove_dir(&dir);
    }
    Ok(())
}

/// Why linked folders don't work in some terminals here, if so.
pub fn problem() -> Option<String> {
    let dir = claude_dirs().into_iter().next()?;
    if !is_ours(&dir.join(NAME)) {
        return Some(
            "The small program that makes linked folders work is missing. An antivirus may have removed it. Link a folder again to put it back.".into(),
        );
    }
    let order = std::env::var("PATHEXT")
        .unwrap_or_default()
        .to_ascii_lowercase();
    let at = |ending: &str| order.split(';').position(|entry| entry.trim() == ending);
    if at(".exe").is_some() && at(".com").is_none_or(|com| Some(com) > at(".exe")) {
        return Some("Linked folders don't work here, because this computer's PATHEXT setting puts .exe before .com.".into());
    }
    // npm writes one start file per terminal, and PowerShell prefers its own.
    dir.join("claude.ps1").is_file().then(|| {
        "Claude Code was installed with npm here, so linked folders work in Command Prompt only. With Claude's own installer they work in every terminal.".into()
    })
}

/// The folders with a Claude Code in the order a new terminal looks: the
/// computer's list, the user's, then the official install.
fn claude_dirs() -> Vec<PathBuf> {
    // Never the real computer's folders in a test.
    if cfg!(any(test, debug_assertions)) {
        if let Some(only) = std::env::var_os("CC_LOGINS_TEST_CLAUDE_DIR") {
            return vec![only.into()];
        }
        if cfg!(test) {
            return Vec::new();
        }
    }
    let path = format!(
        "{};{}",
        win::system_path_expanded().unwrap_or_default(),
        win::user_path_expanded().unwrap_or_default()
    );
    let official = crate::paths::home_dir().join(".local").join("bin");
    entries(&path)
        .map(PathBuf::from)
        .chain([official])
        .filter(|dir| !dir.ends_with(Path::new(".cc-logins").join("homes").join("bin")))
        .filter(|dir| {
            ["claude.exe", "claude.cmd"]
                .iter()
                .any(|name| dir.join(name).is_file())
        })
        .collect()
}

/// Make one link that Windows allows only with permission: it asks the user.
pub fn ask_for_links(pairs: &[(PathBuf, PathBuf)]) -> bool {
    use std::os::windows::process::CommandExt;
    let script = "Start-Process cmd.exe -Verb RunAs -WindowStyle Hidden -Wait -ArgumentList ('/d /c ' + $env:CC_LOGINS_LINKS)";
    let links: Vec<_> = pairs
        .iter()
        .map(|(real, link)| format!("mklink \"{}\" \"{}\"", link.display(), real.display()))
        .collect();
    let asked = std::process::Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command", script])
        .env("CC_LOGINS_LINKS", links.join(" & "))
        .creation_flags(crate::claude_cli::CREATE_NO_WINDOW)
        .status();
    asked.is_ok_and(|status| status.success())
}

fn entries(path: &str) -> impl Iterator<Item = &str> {
    path.split(';')
        .map(str::trim)
        .filter(|entry| !entry.is_empty())
}

fn same(entry: &str, dir: &Path) -> bool {
    let key = |text: &str| {
        text.trim()
            .replace('/', "\\")
            .trim_end_matches('\\')
            .to_lowercase()
    };
    key(entry) == key(&dir.to_string_lossy())
}

/// Windows lets a program that is running be moved but not deleted, so it goes
/// to the temporary folder, which Windows clears.
fn retire(program: &Path) -> io::Result<()> {
    match std::fs::remove_file(program) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => {
            let name = format!("cc-logins-{}.old", chrono::Utc::now().timestamp_millis());
            std::fs::rename(program, std::env::temp_dir().join(&name))
                .or_else(|_| std::fs::rename(program, program.with_file_name(name)))
        }
        _ => Ok(()),
    }
}

mod win {
    //! The per-user `Path` registry value, edited the way the System
    //! Properties dialog does: read raw (unexpanded, keeping its type) and
    //! write back with the same type, then announce the change so Explorer
    //! and new terminals pick it up. Never `setx`, which truncates at 1024
    //! characters, and never PowerShell's SetEnvironmentVariable, which
    //! flattens `%VAR%` entries.

    use std::io;

    use windows_sys::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_MORE_DATA, ERROR_SUCCESS};
    use windows_sys::Win32::System::Registry::{
        RegDeleteKeyValueW, RegGetValueW, RegSetKeyValueW, HKEY, HKEY_CURRENT_USER,
        HKEY_LOCAL_MACHINE, REG_EXPAND_SZ, RRF_NOEXPAND, RRF_RT_REG_EXPAND_SZ, RRF_RT_REG_SZ,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        SendMessageTimeoutW, HWND_BROADCAST, SMTO_ABORTIFHUNG, WM_SETTINGCHANGE,
    };

    const USER_ENV: &str = "Environment";
    const SYSTEM_ENV: &str = r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment";
    const PATH_VALUE: &str = "Path";

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    /// A string value and its registry type, or `None` when absent.
    /// `expand` asks the registry to expand `%VAR%` references.
    fn read_string(
        root: HKEY,
        subkey: &str,
        name: &str,
        expand: bool,
    ) -> io::Result<Option<(String, u32)>> {
        let subkey = wide(subkey);
        let name = wide(name);
        // Expansion only applies without RRF_NOEXPAND, and the registry then
        // reports REG_EXPAND_SZ values as REG_SZ, so only that type is asked
        // for; asking for REG_EXPAND_SZ without RRF_NOEXPAND is an error.
        let flags = if expand {
            RRF_RT_REG_SZ
        } else {
            RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ | RRF_NOEXPAND
        };
        let mut kind: u32 = 0;
        let mut size: u32 = 0;
        // SAFETY: a size query: valid NUL-terminated names, null data buffer.
        let status = unsafe {
            RegGetValueW(
                root,
                subkey.as_ptr(),
                name.as_ptr(),
                flags,
                &mut kind,
                std::ptr::null_mut(),
                &mut size,
            )
        };
        if status == ERROR_FILE_NOT_FOUND {
            return Ok(None);
        }
        if status != ERROR_SUCCESS {
            return Err(io::Error::from_raw_os_error(status as i32));
        }
        loop {
            let mut buffer: Vec<u16> = vec![0; (size as usize).div_ceil(2) + 1];
            let mut bytes = (buffer.len() * 2) as u32;
            // SAFETY: `buffer` is writable for `bytes` bytes.
            let status = unsafe {
                RegGetValueW(
                    root,
                    subkey.as_ptr(),
                    name.as_ptr(),
                    flags,
                    &mut kind,
                    buffer.as_mut_ptr().cast(),
                    &mut bytes,
                )
            };
            if status == ERROR_MORE_DATA {
                // The value grew between the two calls.
                size = bytes;
                continue;
            }
            if status != ERROR_SUCCESS {
                return Err(io::Error::from_raw_os_error(status as i32));
            }
            let len = (bytes as usize / 2).min(buffer.len());
            let text = String::from_utf16_lossy(&buffer[..len]);
            return Ok(Some((text.trim_end_matches('\0').to_string(), kind)));
        }
    }

    /// The user's `Path`, unexpanded, and its type (`REG_EXPAND_SZ` if the
    /// value does not exist yet, which is what Windows itself creates).
    pub fn user_path_raw() -> io::Result<(String, u32)> {
        Ok(read_string(HKEY_CURRENT_USER, USER_ENV, PATH_VALUE, false)?
            .unwrap_or((String::new(), REG_EXPAND_SZ)))
    }

    pub fn user_path_expanded() -> io::Result<String> {
        Ok(read_string(HKEY_CURRENT_USER, USER_ENV, PATH_VALUE, true)?
            .map(|(value, _)| value)
            .unwrap_or_default())
    }

    pub fn system_path_expanded() -> io::Result<String> {
        Ok(
            read_string(HKEY_LOCAL_MACHINE, SYSTEM_ENV, PATH_VALUE, true)?
                .map(|(value, _)| value)
                .unwrap_or_default(),
        )
    }

    pub fn set_user_path(value: &str, kind: u32) -> io::Result<()> {
        let subkey = wide(USER_ENV);
        let name = wide(PATH_VALUE);
        let data = wide(value);
        // SAFETY: valid NUL-terminated names; `data` is readable for the
        // byte length given, including its terminating NUL as the API wants.
        let status = unsafe {
            RegSetKeyValueW(
                HKEY_CURRENT_USER,
                subkey.as_ptr(),
                name.as_ptr(),
                kind,
                data.as_ptr().cast(),
                (data.len() * 2) as u32,
            )
        };
        if status == ERROR_SUCCESS {
            Ok(())
        } else {
            Err(io::Error::from_raw_os_error(status as i32))
        }
    }

    /// There was no value before this app's entry, so none is left behind.
    pub fn delete_user_path() -> io::Result<()> {
        let (subkey, name) = (wide(USER_ENV), wide(PATH_VALUE));
        // SAFETY: valid NUL-terminated names.
        let status =
            unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, subkey.as_ptr(), name.as_ptr()) };
        if status == ERROR_SUCCESS {
            Ok(())
        } else {
            Err(io::Error::from_raw_os_error(status as i32))
        }
    }

    /// Tell Explorer (and so every terminal it starts from now on) that the
    /// environment changed. Hung windows are skipped rather than waited on.
    pub fn broadcast_environment_change() {
        let area = wide("Environment");
        let mut result: usize = 0;
        // SAFETY: `area` outlives the call; the result pointer is valid.
        unsafe {
            SendMessageTimeoutW(
                HWND_BROADCAST,
                WM_SETTINGCHANGE,
                0,
                area.as_ptr() as isize,
                SMTO_ABORTIFHUNG,
                2000,
                &mut result,
            );
        }
    }
}
