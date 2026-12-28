//! cc-logins.
//!
//! A tray and screen-edge notch application that reports Claude Code account
//! quota and switches between accounts. It refreshes OAuth tokens and reads usage telemetry, and
//! hands credentials to the official Claude Code binary. It never proxies model
//! traffic and has no server.
//!
//! Portions of the credential, path and usage logic are ported from
//! claude-swap (MIT) — https://github.com/realiti4/claude-swap

pub mod account_dialog;
pub mod billing;
pub mod claude_cli;
pub mod claude_locks;
pub mod commands;
pub mod credentials;
pub mod durable_fs;
pub mod entry_points;
pub mod folders;
pub mod hex;
pub mod history;
pub mod linked_settings;
pub mod links;
pub mod linux;
pub mod locking;
pub mod login;
pub mod migrate;
pub mod model;
pub mod notch;
pub mod oauth;
pub mod oauth_quarantine;
pub mod oauth_refresh;
pub mod paths;
pub mod poll_budget;
pub mod poller;
pub mod recovery_store;
pub mod resilience;
pub mod runtime;
pub mod settings;
pub mod switch_journal;
pub mod switch_transaction;
pub mod switcher;
pub mod tray;
pub mod tray_menu;
pub mod usage_cache;
#[cfg(windows)]
mod windows_launcher;
pub mod wsl;

#[cfg(test)]
mod test_support;

use tauri::{
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Manager, WindowEvent,
};
use tray::{AmbientTheme, IconSpec};

// The tray redraw cache (`poller::TrayCache`), the icon rasterisation size
// (`poller::TRAY_PX`), and the tooltip text (`poller::tray_tooltip`) all used
// to be duplicated here — a second, independent copy of exactly the same
// "paint the tray" logic that only this module's one-time startup call used.
// Two implementations of one on-screen icon is a drift hazard by
// construction (this is how the tooltip here ended up `Switching`-aware
// while the poller's own copy silently wasn't), so painting now goes through
// `poller::paint_icon`/`publish_snapshot`/`publish_switching`, which are also
// the only functions that touch `poller::TrayCache` — see that type's doc
// comment for the full rationale.

/// Show and focus the main window. The window always exists; it is only hidden.
///
/// With the notch on, opening the main window also brings the macOS dock icon
/// back for as long as it is open (D6), so the entry points are re-evaluated.
fn reveal(app: &tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
        // No-op off Linux. See `linux::nudge_window` for the focus bug this
        // works around and why a plain `set_focus` is not enough there.
        linux::nudge_window(w);
    }
    // May run on a plugin's thread (single-instance), so hop to the main one.
    entry_points::apply_soon(app);
}

/// Toggle the tray popover, anchored to the tray icon.
///
/// The popover is the product's primary surface — the dashboard is the rare
/// case — so a tray left-click opens this, not the main window.
///
/// Positioning has to happen in Rust: the tray icon's screen rectangle arrives
/// on the click event and there is no reliable cross-platform way to obtain it
/// from JavaScript.
fn toggle_popover(app: &tauri::AppHandle, anchor: tauri::Rect) {
    let Some(w) = app.get_webview_window("popover") else {
        return;
    };

    // Second click closes it, like a real menu.
    if w.is_visible().unwrap_or(false) {
        let _ = w.hide();
        return;
    }

    if let Some(pos) = popover_position(&w, anchor) {
        let _ = w.set_position(tauri::Position::Physical(pos));
    }
    let _ = w.show();
    let _ = w.set_focus();
    linux::nudge_window(w);
}

/// Show the popover without a tray-icon anchor, centred on screen.
///
/// Linux's AppIndicator backend emits no `TrayIconEvent` at all, so the
/// left-click route below is dead there and this menu route is the only way to
/// reach the popover.
fn toggle_popover_centered(app: &tauri::AppHandle) {
    let Some(w) = app.get_webview_window("popover") else {
        return;
    };
    if w.is_visible().unwrap_or(false) {
        let _ = w.hide();
        return;
    }
    let _ = w.center();
    let _ = w.show();
    let _ = w.set_focus();
    linux::nudge_window(w);
}

/// Work out where to put the popover given the tray icon's rectangle.
///
/// Returns `None` if any of the geometry is unavailable, in which case the
/// window keeps its last position — visibly wrong beats not opening at all.
fn popover_position(
    w: &tauri::WebviewWindow,
    anchor: tauri::Rect,
) -> Option<tauri::PhysicalPosition<i32>> {
    let scale = w.scale_factor().ok()?;
    let win = w.outer_size().ok()?;
    let icon: tauri::PhysicalPosition<f64> = anchor.position.to_physical(scale);
    let icon_size: tauri::PhysicalSize<f64> = anchor.size.to_physical(scale);

    let monitor = w.current_monitor().ok().flatten()?;
    let screen = monitor.size();
    let screen_pos = monitor.position();

    // Centre horizontally on the icon, then clamp inside the monitor so a
    // tray icon near the screen edge does not push the panel off-screen.
    let margin = (8.0 * scale) as i32;
    let centred = icon.x as i32 + (icon_size.width as i32 / 2) - (win.width as i32 / 2);
    let min_x = screen_pos.x + margin;
    let max_x = screen_pos.x + screen.width as i32 - win.width as i32 - margin;
    let x = centred.clamp(min_x.min(max_x), max_x.max(min_x));

    // Flip above or below the icon depending on which half of the screen the
    // tray sits in — the Windows taskbar is usually at the bottom, but not
    // always, and macOS puts the menu bar at the top.
    let icon_mid_y = icon.y as i32 + (icon_size.height as i32 / 2);
    let screen_mid_y = screen_pos.y + (screen.height as i32 / 2);
    let y = if icon_mid_y > screen_mid_y {
        icon.y as i32 - win.height as i32 - margin // tray at bottom: open upward
    } else {
        icon.y as i32 + icon_size.height as i32 + margin // tray at top: open downward
    };

    Some(tauri::PhysicalPosition::new(x, y))
}

/// Startup backstop for `switcher::remove_account`: delete account backups
/// that no registry slot references, so a recycled slot number never inherits
/// another account's files. Best-effort and logged; never touches the live
/// Claude Code login.
fn sweep_orphaned_backups() {
    match switcher::sweep_orphaned_slot_files() {
        Ok(0) => {}
        Ok(found) => log::info!("swept {found} orphaned account backup file(s)"),
        Err(error) => log::warn!("orphaned account backup sweep skipped: {error}"),
    }
}

/// Where the log file lives. Returned so the UI and bug reports can point at it.
pub fn log_path() -> std::path::PathBuf {
    dirs::data_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join("cc-logins")
        .join("app.log")
}

/// Send logs to a file rather than stderr.
///
/// A GUI process has no terminal attached in the normal case, so stderr output
/// is simply lost — which is how a usage-fetch failure became invisible and
/// surfaced as a wrong number on screen instead of a diagnosable error. A file
/// also survives the session, so a user can attach it to a bug report.
fn init_logging() {
    let path = log_path();
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }

    let mut builder = env_logger::Builder::from_env(
        env_logger::Env::default().default_filter_or("cc_logins_lib=debug,info"),
    );
    builder.format_timestamp_millis();

    // On failure, fall through and let env_logger keep its default stderr
    // target: losing the log is better than not starting, and must never stop
    // the app booting.
    if let Ok(file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
    {
        builder.target(env_logger::Target::Pipe(Box::new(file)));
    }

    let _ = builder.try_init();
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Without this, every `log::warn!` in oauth.rs, poller.rs and
    // credentials.rs is silently discarded — which is exactly how a usage-fetch
    // failure became invisible and surfaced as a wrong number in the UI instead
    // of a diagnosable error. Default to `info` for our own crate; override
    // with RUST_LOG for more.
    // Before logging, so a panic during logging setup is still captured.
    //
    // The release profile now unwinds rather than aborts (see Cargo.toml):
    // `poller.rs` builds its "one bad tick cannot kill the daemon" guarantee on
    // `catch_unwind`, which an abort makes unreachable. This hook is what turns
    // a crash from silent into diagnosable.
    resilience::install();

    init_logging();
    log::info!("cc-logins starting");

    // Everything below happens BEFORE the builder, because windows declared in
    // tauri.conf.json start loading their webview before `setup()` runs. The
    // popover is one of them: it is hidden, but its JS still executes and calls
    // `snapshot` on mount, which produced "state not managed for field `state`"
    // when `AppState` was only managed inside `setup`.
    #[cfg_attr(not(target_os = "linux"), allow(unused_mut))]
    let mut context = tauri::generate_context!();
    // GTK holds a fixed-size window at 200x200 and ignores every `set_size`, so
    // there the widget and the tray panel have to be resizable.
    #[cfg(target_os = "linux")]
    for window in &mut context.config_mut().app.windows {
        window.resizable = true;
    }

    // Same derivation Tauri's `app_data_dir()` uses — `dirs::data_dir()` joined
    // with the identifier — taken from the generated context rather than
    // hardcoded, so it cannot drift from tauri.conf.json. Verified against
    // Tauri's own resolver in `setup` below.
    let data_dir = dirs::data_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join(&context.config().identifier);

    // One-time migration across the bundle identifier rename
    // (dev.apex36.cc-logins -> cc-logins). Tauri
    // derives app_data_dir() from the identifier, so the rename alone would
    // move this app's data tree to a new, empty directory and silently orphan
    // a real user's accounts one directory over. Must run before
    // `set_store_root`/`AppState::new`, since both read from `data_dir`. See
    // migrate.rs for the safety model (copy-verify-retire, never delete).
    if let Some(parent) = data_dir.parent() {
        let old_data_dirs = [
            parent.join("dev.apex36.cc-logins"),
            parent.join("dev.apex36.claude-account-switcher"),
        ];
        migrate::migrate_app_data_chain(&old_data_dirs, &data_dir);
    }

    // Point the vault at our own directory before anything reads it. Not a
    // setting, deliberately: this app once wrote its registry and credential
    // backups into another tool's directory, which coupled the two blast
    // radii and destroyed a user's accounts there. The vault is ours
    // unconditionally.
    paths::set_store_root(data_dir.join("accounts"));
    log::info!("account vault: {}", paths::backup_root().display());

    match switch_transaction::recover_pending_switch() {
        Ok(switch_transaction::RecoveryDisposition::NothingToRecover) => {}
        Ok(disposition) => log::warn!("recovered interrupted account switch: {disposition:?}"),
        Err(error) => {
            log::error!("automatic switch recovery failed; switching remains disabled: {error}")
        }
    }

    // A 0.4 test build moved logins into per-account folders and deleted the
    // saved copies this version swaps from. Save them back, once.
    match switcher::import_profile_logins() {
        Ok(0) => {}
        Ok(count) => log::info!("imported {count} login(s) from 0.4 account folders"),
        Err(error) => log::warn!("could not import logins from 0.4 account folders: {error}"),
    }

    // Console keys added before they were tagged: show them in dollars.
    match switcher::tag_console_keys() {
        Ok(0) => {}
        Ok(count) => log::info!("tagged {count} Console key account(s)"),
        Err(error) => log::warn!("could not tag Console key accounts: {error}"),
    }

    // Backstop for isolated-login temp dirs. They clean up on Drop, but an
    // abort runs no destructors, and one of those briefly holds a real
    // credential. Only sweeps dirs older than an hour so a login running in
    // another instance is never removed mid-flight.
    let swept = login::sweep_stale_login_dirs(std::time::Duration::from_secs(3600));
    if swept > 0 {
        log::info!(
            "swept {swept} stale login director{}",
            if swept == 1 { "y" } else { "ies" }
        );
    }

    let app_state = commands::AppState::new(data_dir.clone());

    tauri::Builder::default()
        // Must be registered first so a second launch is rejected before it
        // touches any credential state.
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            reveal(app);
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        // Registers the plugin; the frontend (src/lib/updater.ts) owns when it
        // runs — once ~30s after launch and then daily, asking GitHub only
        // whether a newer release exists, matching the README's promise.
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .manage(poller::TrayCache::default())
        .manage(tray_menu::TrayMenuState::default())
        .manage(account_dialog::Shared::default())
        // Managed here, not in `setup`: a config-declared window's webview can
        // invoke a command before `setup` has run.
        .manage(app_state)
        // The notch's native menu is a popup, so its events arrive app-wide.
        // The handler ignores every id that is not the notch menu's.
        .on_menu_event(|app, event| entry_points::handle_menu_event(app, event.id.as_ref()))
        // Read-only commands are safe on a timer; `switch_account` mutates
        // credentials and must only ever be user-initiated. See commands.rs.
        .invoke_handler(tauri::generate_handler![
            commands::accounts,
            commands::snapshot,
            commands::refresh_snapshot,
            commands::environments,
            commands::switch_account,
            commands::add_current_account,
            commands::interactive_login,
            commands::cancel_login,
            commands::relogin_account,
            commands::add_token,
            commands::set_account_enabled,
            commands::set_account_alias,
            commands::set_account_colour,
            commands::hold_renewals,
            commands::set_billing_limits,
            commands::set_billing_key,
            commands::refresh_billing,
            commands::remove_account,
            commands::reorder_accounts,
            commands::wake_environment,
            commands::history_summary,
            commands::history_series,
            commands::history_samples,
            commands::history_available,
            commands::get_settings,
            commands::get_daemon_status,
            commands::update_settings,
            commands::snooze_auto_switch,
            commands::resume_auto_switch,
            commands::folders,
            commands::link_folder,
            commands::remove_links,
            commands::current_login,
            commands::data_locations,
            commands::claude_binary_status,
            commands::account_dialog_status,
            commands::retry_account_dialog,
            commands::open_main,
            commands::quit_app,
            commands::notch_show_menu,
            notch::notch_status,
            notch::notch_ready,
            notch::notch_set_mode,
            notch::notch_drag_start,
            notch::notch_drag_move,
            notch::notch_drag_end,
            notch::notch_nudge,
            notch::notch_commit_offset,
        ])
        .setup(move |app| {
            let handle = app.handle().clone();

            // The data dir was computed before the builder so state could be
            // managed early. Confirm that derivation still matches Tauri's own
            // resolver, so a change on their side surfaces as a log line rather
            // than a silently split data directory.
            match app.path().app_data_dir() {
                Ok(resolved) if resolved != data_dir => log::warn!(
                    "app_data_dir mismatch: using {} but Tauri resolves {}",
                    data_dir.display(),
                    resolved.display()
                ),
                _ => {}
            }

            // Start the background poller.
            //
            // It polls READ-ONLY commands and records history. It is allowed to
            // call `switcher::switch_to` only when the user has explicitly
            // enabled auto-switch, which defaults to false — software that
            // starts moving credentials before being asked is not trustworthy.
            {
                let policy_rx = app
                    .state::<commands::AppState>()
                    .settings
                    .subscribe_policy();
                let poller_handle = handle.clone();
                tauri::async_runtime::spawn(async move {
                    poller::run(poller_handle, policy_rx).await;
                });
                tauri::async_runtime::spawn(poller::watch_login(handle.clone()));
            }

            // Off the UI thread: it waits on the vault lock. After the
            // single-instance check, so a rejected second launch never sweeps.
            tauri::async_runtime::spawn_blocking(sweep_orphaned_backups);
            tauri::async_runtime::spawn(async {
                let _ = tokio::task::spawn_blocking(|| {
                    links::refresh();
                    // So the Folders page opens at once.
                    let _ = folders::scan();
                })
                .await;
                loop {
                    tokio::time::sleep(std::time::Duration::from_secs(60)).await;
                    let _ = tokio::task::spawn_blocking(links::tidy).await;
                }
            });

            // Dollar figures for API-key accounts. Independent of the quota
            // poller and its budget; the next poll publishes what this reads.
            tauri::async_runtime::spawn(async {
                tokio::time::sleep(std::time::Duration::from_secs(15)).await;
                loop {
                    match tokio::task::spawn_blocking(switcher::read_accounts).await {
                        Ok(Ok(accounts)) => billing::refresh(&accounts).await,
                        Ok(Err(error)) => log::debug!("billing refresh skipped: {error}"),
                        Err(error) => log::debug!("billing refresh skipped: {error}"),
                    }
                    tokio::time::sleep(billing::REFRESH_EVERY).await;
                }
            });

            // Claude Code's "session belongs to another account" prompt: make
            // settings.json match the setting, and note which Claude Code is
            // installed. Off the UI thread (it runs `claude --version`), and
            // nothing waits for it; the Settings screen is sent the result.
            {
                let account_dialog_handle = handle.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    commands::start_account_dialog(&account_dialog_handle);
                });
            }

            // A hard process termination leaves Claude Code's proper-lockfile
            // directories behind. Claude Code deliberately protects a fresh
            // credential lock for 60 seconds, so the synchronous startup
            // attempt may truthfully defer recovery. Retry off the UI thread
            // until that compatibility boundary passes; stop after six
            // attempts and leave the durable recoveryRequired gate in place.
            if switch_transaction::recovery_requirement().is_some() {
                tauri::async_runtime::spawn(async move {
                    for attempt in 1..=6 {
                        tokio::time::sleep(std::time::Duration::from_secs(10)).await;
                        let result = tokio::task::spawn_blocking(|| {
                            switch_transaction::recover_pending_switch()
                        })
                        .await;
                        match result {
                            Ok(Ok(disposition)) => {
                                log::warn!(
                                    "background switch recovery succeeded on attempt {attempt}: \
                                     {disposition:?}"
                                );
                                break;
                            }
                            Ok(Err(error)) => log::warn!(
                                "background switch recovery attempt {attempt} deferred: {error}"
                            ),
                            Err(error) => log::warn!(
                                "background switch recovery task {attempt} failed: {error}"
                            ),
                        }
                    }
                });
            }

            // Fixed actions only until the first snapshot is published; the
            // account rows are added by `tray_menu::schedule_update`.
            let (menu, _) = tray_menu::build_menu(app.handle(), &[])?;

            // The tray is built in Rust rather than declared in tauri.conf.json;
            // declaring it in both produces two tray icons.
            TrayIconBuilder::with_id(tray_menu::TRAY_ID)
                .menu(&menu)
                // Left click belongs to the popover, not the context menu.
                .show_menu_on_left_click(false)
                .icon_as_template(cfg!(target_os = "macos"))
                // Runs on the main thread: every arm only shows a window or
                // spawns work, never waits on it.
                .on_menu_event(|app, event| match event.id.as_ref() {
                    // Also the only way to the popover on Linux, where
                    // AppIndicator delivers no tray click events.
                    tray_menu::ids::QUOTA => toggle_popover_centered(app),
                    tray_menu::ids::OPEN => reveal(app),
                    tray_menu::ids::QUIT => app.exit(0),
                    // The notch's menu events can reach this handler too; they
                    // are handled app-wide by `entry_points::handle_menu_event`.
                    other if entry_points::is_notch_menu_id(other) => {}
                    other => tray_menu::on_account_click(app, other),
                })
                .on_tray_icon_event(|icon, event| {
                    // Left click opens the popover, not the dashboard: the
                    // popover is what people actually use, ~20 times a day.
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        rect,
                        ..
                    } = event
                    {
                        toggle_popover(icon.app_handle(), rect);
                    }
                })
                .build(app)?;

            // No reading yet: the poller paints the first real one.
            // A failure here must not abort startup — see `poller::paint_icon`'s
            // "never fails the caller" contract, the same one every mutating
            // command's tray paint relies on.
            poller::paint_icon(
                &handle,
                IconSpec::blank(tray::State::Stale, AmbientTheme::detect()),
            );

            // Show the notch, confirm it is on screen, and only then hide the
            // tray icon: the tray is built above exactly as before and may
            // flash briefly. Any failure leaves it in place (U-2, R2, R6). The
            // main window still opens at launch (D7).
            entry_points::apply(&handle);
            entry_points::start_watchdog(&handle);

            // The main window is created by Tauri from tauri.conf.json with
            // `visible: true`, so it never passed through `reveal()` and never
            // got nudged — exactly the "first click after launch does nothing"
            // case linux.rs exists to fix. No-op off Linux.
            if let Some(w) = app.get_webview_window("main") {
                linux::nudge_window(w);
            }

            Ok(())
        })
        // The notch's page is not ready again whenever it (re)loads (C1). On
        // macOS a lost web-content process is reloaded by tauri-runtime-wry, so
        // this fires. wry has no such hook on Windows or Linux: a crash after
        // `notch_ready` is not seen there (research-fix-r.md).
        .on_page_load(|webview, payload| {
            if webview.label() == notch::NOTCH_LABEL
                && payload.event() == tauri::webview::PageLoadEvent::Started
            {
                let visible = webview.window().is_visible().unwrap_or(false);
                notch::page_load_started(webview.app_handle(), visible);
            }
        })
        .on_window_event(|window, event| match event {
            // Closing a window keeps the app alive; quitting is an explicit
            // action (tray menu, notch menu, Settings → About).
            WindowEvent::CloseRequested { api, .. } => {
                api.prevent_close();
                if window.label() == notch::NOTCH_LABEL {
                    // Alt+F4 / Cmd+W on the notch must never hide the only way
                    // in: it shrinks to its collapsed size and stays (W5).
                    notch::collapse(window.app_handle());
                } else {
                    let _ = window.hide();
                    if window.label() == "main" {
                        // The macOS dock icon goes with the main window (D6).
                        entry_points::apply(window.app_handle());
                    }
                }
            }
            // The notch moved (or its display's scale changed): check soon
            // that it is still on screen.
            WindowEvent::Moved(_) | WindowEvent::ScaleFactorChanged { .. }
                if window.label() == notch::NOTCH_LABEL =>
            {
                entry_points::wake_watchdog();
            }
            _ => {}
        })
        .build(context)
        .expect("error while running tauri application")
        .run(|app, event| {
            if let tauri::RunEvent::ExitRequested { code, api, .. } = &event {
                finish_renewals_before_exit(app, *code, api);
            }
        });
}

/// Every quit and restart passes here. A login being renewed is lost if the
/// app exits before the reply is saved, so wait for it with the windows hidden.
fn finish_renewals_before_exit(
    app: &tauri::AppHandle,
    code: Option<i32>,
    api: &tauri::ExitRequestApi,
) {
    static WAITED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    if WAITED.load(std::sync::atomic::Ordering::Relaxed) || !oauth_refresh::stop_new_renewals() {
        return;
    }
    log::info!("quitting once the login being renewed is saved");
    for window in app.webview_windows().values() {
        let _ = window.hide();
    }
    if code == Some(tauri::RESTART_EXIT_CODE) {
        // Tauri does not let a restart be postponed, so wait right here.
        oauth_refresh::wait_for_renewals(oauth_refresh::RENEWAL_WAIT);
        return;
    }
    api.prevent_exit();
    let app = app.clone();
    std::thread::spawn(move || {
        oauth_refresh::wait_for_renewals(oauth_refresh::RENEWAL_WAIT);
        WAITED.store(true, std::sync::atomic::Ordering::Relaxed);
        app.exit(code.unwrap_or(0));
    });
}
