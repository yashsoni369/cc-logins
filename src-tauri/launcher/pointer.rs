//! A folder's pointer: a directory link to the Claude folder its chats use.
//! It is changed in one step, because a running chat keeps it open. Shared by
//! the app and the launcher, so it uses `std` only.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

/// Where it points now.
pub fn target(pointer: &Path) -> Option<PathBuf> {
    let text = fs::read_link(pointer).ok()?.to_string_lossy().into_owned();
    let text = text.strip_prefix(r"\\?\").unwrap_or(&text);
    Some(text.strip_prefix(r"\??\").unwrap_or(text).into())
}

#[cfg(unix)]
pub fn set(pointer: &Path, target: &Path) -> io::Result<()> {
    let next = pointer.with_extension(format!("new-{}", std::process::id()));
    let _ = fs::remove_file(&next);
    std::os::unix::fs::symlink(target, &next)?;
    fs::rename(&next, pointer)
}

#[cfg(windows)]
pub fn set(pointer: &Path, target: &Path) -> io::Result<()> {
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::AsRawHandle;

    const GENERIC_WRITE: u32 = 0x4000_0000;
    const OPEN_THE_LINK_ITSELF: u32 = 0x0220_0000;
    const SET_REPARSE_POINT: u32 = 0x0009_00A4;
    const JUNCTION: u32 = 0xA000_0003;

    if fs::symlink_metadata(pointer).is_err() {
        fs::create_dir(pointer)?;
    }
    let shown: Vec<u16> = target.to_string_lossy().encode_utf16().collect();
    let real: Vec<u16> = r"\??\"
        .encode_utf16()
        .chain(shown.iter().copied())
        .collect();
    let (real_len, shown_len) = (real.len() * 2, shown.len() * 2);
    let mut body: Vec<u16> = vec![0, real_len as u16, real_len as u16 + 2, shown_len as u16];
    body.extend(real.iter().chain(&[0]).chain(&shown).chain(&[0]));
    let mut data = JUNCTION.to_le_bytes().to_vec();
    data.extend((body.len() as u32 * 2).to_le_bytes());
    data.extend(body.iter().flat_map(|unit| unit.to_le_bytes()));

    let link = fs::OpenOptions::new()
        .access_mode(GENERIC_WRITE)
        .custom_flags(OPEN_THE_LINK_ITSELF)
        .open(pointer)?;
    let mut returned = 0;
    // SAFETY: `data` is readable for the length given; nothing is written back.
    let done = unsafe {
        DeviceIoControl(
            link.as_raw_handle(),
            SET_REPARSE_POINT,
            data.as_ptr().cast(),
            data.len() as u32,
            std::ptr::null_mut(),
            0,
            &mut returned,
            std::ptr::null_mut(),
        )
    };
    if done == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(windows)]
#[link(name = "kernel32")]
extern "system" {
    fn DeviceIoControl(
        handle: *mut std::ffi::c_void,
        code: u32,
        input: *const std::ffi::c_void,
        input_len: u32,
        output: *mut std::ffi::c_void,
        output_len: u32,
        returned: *mut u32,
        overlapped: *mut std::ffi::c_void,
    ) -> i32;
}
