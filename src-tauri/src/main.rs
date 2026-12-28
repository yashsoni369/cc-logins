// Prevents an additional console window on Windows in release.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // The Windows uninstaller runs this; see installer/hooks.nsh.
    if std::env::args().nth(1).as_deref() == Some("--unlink-all") {
        if let Err(error) = cc_logins_lib::links::remove_all() {
            eprintln!("CC Logins: could not put everything back: {error}");
        }
        return;
    }

    // Must run before `cc_logins_lib::run()` builds the Tauri webview:
    // WebKitGTK reads its `WEBKIT_DISABLE_*` environment variables once, at
    // library-init time, so setting them from inside `.setup()` (i.e. after
    // a webview already exists) would be too late. See
    // `cc_logins_lib::linux` for what each variable fixes, the sources for
    // each, and the confidence level — no-op on Windows/macOS.
    cc_logins_lib::linux::apply_webkit_env_workarounds();

    cc_logins_lib::run()
}
