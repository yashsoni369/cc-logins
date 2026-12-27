//! The small `claude` program that makes linked folders work on Windows.
//!
//! PowerShell blocks start-up scripts by default and Command Prompt has none,
//! so instead of a shell function a program named `claude` comes first in the
//! user's `Path`. It is written when the first folder is linked and taken away
//! with the last one. What it does is in `launcher/claude.rs`.

use std::io;
use std::path::{Path, PathBuf};

const PROGRAM: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/claude-launcher.exe"));
const NAME: &str = "claude.exe";
/// A copy that was running when it had to go: Windows lets it be renamed only.
const RETIRED: &str = "claude.exe.old-";

/// Write the program, or a newer one, and put its folder first in `Path`.
pub fn install(dir: &Path) -> io::Result<()> {
    std::fs::create_dir_all(dir)?;
    sweep(dir);
    let program = dir.join(NAME);
    if std::fs::read(&program).ok().as_deref() != Some(PROGRAM) {
        retire(&program)?;
        std::fs::write(&program, PROGRAM)?;
    }
    let (path, kind) = win::user_path_raw()?;
    if !entries(&path).any(|entry| same(entry, dir)) {
        let first = dir.to_string_lossy();
        let path = if path.is_empty() {
            first.into_owned()
        } else {
            format!("{first};{path}")
        };
        win::set_user_path(&path, kind)?;
        win::broadcast_environment_change();
    }
    Ok(())
}

/// Take both away again, leaving the rest of `Path` as it was.
pub fn uninstall(dir: &Path) -> io::Result<()> {
    let (path, kind) = win::user_path_raw()?;
    if entries(&path).any(|entry| same(entry, dir)) {
        let rest = match path.split_once(';') {
            Some((first, rest)) if same(first, dir) => rest.to_string(),
            _ => {
                let kept: Vec<&str> = path.split(';').filter(|entry| !same(entry, dir)).collect();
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
    retire(&dir.join(NAME))?;
    sweep(dir);
    Ok(())
}

/// Why linked folders don't work in PowerShell and Command Prompt, if so.
pub fn problem(dir: &Path) -> Option<String> {
    if !dir.join(NAME).is_file() {
        return Some(
            "The small program that makes linked folders work is missing. An antivirus may have removed it. Unlink a folder and link it again to put it back.".into(),
        );
    }
    // A new terminal gets the computer's list first, then the user's.
    let path = format!(
        "{};{}",
        win::system_path_expanded().unwrap_or_default(),
        win::user_path_expanded().unwrap_or_default()
    );
    let first = entries(&path).find_map(|entry| {
        let names = ["claude.exe", "claude.cmd"];
        let mut found = names.iter().map(|name| Path::new(entry).join(name));
        found.find(|path| path.is_file())
    })?;
    let ours = first
        .parent()
        .is_some_and(|found| same(&found.to_string_lossy(), dir));
    (!ours).then(|| {
        format!(
            "Linked folders don't work in PowerShell and Command Prompt here: {} comes first, from the Path Windows keeps for the whole computer. Take its folder out of that Path to fix it.",
            first.display()
        )
    })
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

fn retire(program: &Path) -> io::Result<()> {
    match std::fs::remove_file(program) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => {
            let name = format!("{RETIRED}{}", chrono::Utc::now().timestamp_millis());
            std::fs::rename(program, program.with_file_name(name))
        }
        _ => Ok(()),
    }
}

fn sweep(dir: &Path) {
    let old: Vec<PathBuf> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|entry| entry.path())
        .collect();
    for path in old {
        if path
            .file_name()
            .is_some_and(|name| name.to_string_lossy().starts_with(RETIRED))
        {
            let _ = std::fs::remove_file(path);
        }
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
