//! Which entry point the app shows: the notch or the tray icon.
//!
//! The notch replaces the tray icon, but only once it is actually on screen:
//! an app with neither is unreachable. So the decision is one pure function,
//! [`decide`], and one rule that the tests pin over every input combination:
//!
//! > the tray icon is visible, **or** the notch is enabled, supported and
//! > confirmed on screen.
//!
//! [`apply`] is the only code that acts on it, and in a fixed order: show the
//! notch, confirm it is inside the work area **and** that its page said it is
//! ready (`notch_ready`), and only then hide the tray. Any failure on the way
//! leaves the tray visible, and a notch that is shown but not ready within
//! five seconds is hidden again and given up on (`showFailed`). A small watchdog re-checks the
//! notch every 30 seconds and when its monitor changes, and gives up after two
//! failures in a row, which puts the tray back (R3).
//!
//! This module also owns the notch's native menu (right-click and the ⋯
//! button) and what its items do.
//!
//! Threading: [`apply`] touches windows and the tray and is meant for the main
//! thread, where Tauri runs synchronous commands, setup, menu and window
//! events. From anywhere else use [`apply_soon`].

use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex, MutexGuard,
};
use std::time::Duration;

use tauri::{
    menu::{IsMenuItem, Menu, MenuItem, PredefinedMenuItem},
    AppHandle, Emitter, Manager, Wry,
};
use tokio::sync::Notify;

use crate::commands::{self, AppState, MainView};
use crate::notch::{self, NotchReason, Readiness};
use crate::settings::SETTINGS_UPDATED_EVENT;
use crate::tray_menu;

// ── The decision ────────────────────────────────────────────────────────────

/// What is known when deciding.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Inputs {
    /// The "Show the notch" setting.
    pub notch_enabled: bool,
    /// This session can show a notch (not Wayland, and the watchdog has not
    /// given up on it).
    pub notch_supported: bool,
    /// The notch was shown, is inside the primary work area and its page said
    /// it is ready.
    pub notch_confirmed: bool,
    /// The main window is visible.
    pub main_visible: bool,
}

/// What to do about it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Outputs {
    /// Try to show the notch (and confirm it) rather than keep it hidden.
    pub show_notch: bool,
    /// The tray icon is shown.
    pub tray_visible: bool,
    /// macOS: the app has a dock icon (Regular policy) rather than none
    /// (Accessory). Ignored elsewhere.
    pub macos_regular: bool,
}

/// Decide what to show. Pure.
///
/// The tray goes away only when the notch is enabled, supported **and**
/// confirmed, so it can never be hidden without a way in. On macOS the dock
/// icon follows the same rule (D6): none while the notch is the surface,
/// except while the main window is open.
pub fn decide(inputs: Inputs) -> Outputs {
    let show_notch = inputs.notch_enabled && inputs.notch_supported;
    let notch_active = show_notch && inputs.notch_confirmed;
    Outputs {
        show_notch,
        tray_visible: !notch_active,
        macos_regular: !notch_active || inputs.main_visible,
    }
}

// ── Acting on it ────────────────────────────────────────────────────────────

fn main_window_visible(app: &AppHandle) -> bool {
    app.get_webview_window("main")
        .is_some_and(|window| window.is_visible().unwrap_or(false))
}

/// Bring the tray, the notch and (macOS) the dock icon in line with
/// [`decide`], and announce the notch's status. Main thread.
///
/// A settings change, the main window opening or closing and startup all call
/// this, so it also gives the watchdog a fresh start: an explicit action is a
/// reason to try the notch again.
pub fn apply(app: &AppHandle) {
    lock_watchdog().reset();
    run(app);
}

/// [`apply`] on the main thread, from any thread.
pub fn apply_soon(app: &AppHandle) {
    let handle = app.clone();
    if let Err(error) = app.run_on_main_thread(move || apply(&handle)) {
        log::warn!("entry points: could not schedule an update: {error}");
    }
}

fn run(app: &AppHandle) {
    let enabled = notch::notch_enabled(app);
    let supported = notch::supported().is_ok() && !lock_watchdog().gave_up();

    let confirmed = if enabled && supported {
        match notch::show_and_place(app) {
            Ok(()) => notch::confirmed_visible(app),
            Err(reason) => {
                log::warn!("entry points: the notch could not be shown ({reason:?})");
                false
            }
        }
    } else {
        notch::hide(app);
        false
    };

    // Shown: if its page does not say it is ready in time, or stops saying so
    // afterwards (C1b), this gives up on it and the tray stays.
    if enabled && supported {
        arm_ready_deadline(app);
    }

    let outputs = decide(Inputs {
        notch_enabled: enabled,
        notch_supported: supported,
        notch_confirmed: confirmed,
        main_visible: main_window_visible(app),
    });

    set_tray_visible(app, outputs.tray_visible);
    #[cfg(target_os = "macos")]
    set_macos_regular(app, outputs.macos_regular);
    notch::emit_status(app);
}

// ── The readiness deadline (C1) ─────────────────────────────────────────────

/// Who is watching the notch's page: at most one task at a time.
///
/// The task and anyone who wants a watch (`apply` after a reload or a show)
/// meet at this slot, under one lock. A task gives the slot up only after
/// asking, inside that lock, whether anything is left to watch; and whoever
/// changed the page's state did so *before* it asks for a watch. So whichever
/// comes first, a pending load is watched by the old task (it finds the work
/// and keeps the slot) or by a new one (the old one already let go). The old
/// way, a flag cleared after the task had decided to stop, could lose both.
#[derive(Debug)]
pub struct DeadlineSlot {
    owned: bool,
}

impl DeadlineSlot {
    pub const fn new() -> Self {
        Self { owned: false }
    }

    /// Ask for a watch. `true`: the caller must start the task. `false`: one
    /// is running and will see the new state.
    pub fn arm(&mut self) -> bool {
        !std::mem::replace(&mut self.owned, true)
    }

    /// The task is done, whatever there is to watch.
    pub fn release(&mut self) {
        self.owned = false;
    }

    /// The task has run out of things to wait for. Gives the slot up, unless
    /// `still_needed` says that something arrived meanwhile. Returns whether
    /// it was given up: `false` means look again.
    pub fn release_unless(&mut self, still_needed: impl FnOnce() -> bool) -> bool {
        if still_needed() {
            return false;
        }
        self.owned = false;
        true
    }
}

impl Default for DeadlineSlot {
    fn default() -> Self {
        Self::new()
    }
}

static DEADLINE: Mutex<DeadlineSlot> = Mutex::new(DeadlineSlot::new());

fn lock_deadline() -> MutexGuard<'static, DeadlineSlot> {
    DEADLINE
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// What the deadline task does next, from what it sees. Pure.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Watch {
    /// Sleep this long (or until woken), then look again.
    Sleep(Duration),
    /// A deadline passed: give up on the notch.
    GiveUp,
    /// Nothing on screen to watch.
    Done,
}

/// A little past a deadline, so that it has passed when the task looks again.
const DEADLINE_SLACK: Duration = Duration::from_millis(50);

impl Watch {
    /// `beat_left` is the time to the next beat deadline of a ready, shown page.
    fn next(readiness: Readiness, beat_left: Option<Duration>) -> Self {
        match readiness {
            Readiness::Pending(left) => Self::Sleep(left + DEADLINE_SLACK),
            Readiness::TimedOut => Self::GiveUp,
            Readiness::NotWaiting => Self::Done,
            // Ready: sleep to the beat deadline, which each beat moves.
            Readiness::Ready => match beat_left {
                Some(left) => Self::Sleep(left + DEADLINE_SLACK),
                None => Self::Done,
            },
        }
    }
}

/// Wakes the deadline task out of a sleep it no longer needs: the page
/// reloaded, so the deadline it sleeps to (up to 90 s away) is the old page's.
static DEADLINE_WAKE: Notify = Notify::const_new();

/// A page that has just (re)started loading wants its own five seconds, and a
/// task asleep to an older, later deadline would give the dead page that long.
/// Any thread. A wake with nobody asleep leaves one spare permit, which only
/// costs the next sleeper one extra look.
pub fn wake_deadline() {
    DEADLINE_WAKE.notify_one();
}

/// Look, and sleep or stop, until there is something to do other than sleep.
/// A wake ends a sleep early, so the next look sees the state as it is now.
async fn watch_until_decided(
    mut look: impl FnMut() -> (Readiness, Option<Duration>),
    wake: &Notify,
) -> Watch {
    loop {
        let (readiness, beat_left) = look();
        match Watch::next(readiness, beat_left) {
            Watch::Sleep(left) => {
                tokio::select! {
                    () = tokio::time::sleep(left) => {}
                    () = wake.notified() => {}
                }
            }
            decided => return decided,
        }
    }
}

/// Watch the notch's page, once at a time: wait for it to say it is ready
/// (by [`notch::READY_DEADLINE`]) and, once it is, for its next beat (by
/// [`notch::HB_TIMEOUT`] after the last one). If either deadline passes, hide
/// the notch and keep the tray. Sleeps until the next deadline, never polls;
/// a reload wakes it, see [`wake_deadline`]. Any thread.
fn arm_ready_deadline(app: &AppHandle) {
    if !lock_deadline().arm() {
        // The task is asleep to a deadline the state may have moved.
        wake_deadline();
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            let step = watch_until_decided(notch::liveness, &DEADLINE_WAKE).await;
            if step == Watch::GiveUp {
                lock_deadline().release();
                let handle = app.clone();
                if let Err(error) = app.run_on_main_thread(move || give_up_not_ready(&handle)) {
                    log::warn!("entry points: the readiness deadline could not run: {error}");
                }
                return;
            }
            // A reload or a show may have come in since the last look.
            if lock_deadline().release_unless(notch::needs_watching) {
                return;
            }
        }
    });
}

/// The deadline passed. Main thread.
///
/// A notch that never drew is worse than none: a transparent window that
/// covers the screen edge and eats clicks. So it is hidden, the watchdog gives
/// up on it, and [`run`] puts the tray icon back and reports `showFailed`. Any
/// explicit action (settings, the main window, a late `notch_ready`) calls
/// [`apply`], which forgives the watchdog and tries again.
fn give_up_not_ready(app: &AppHandle) {
    if !notch::notch_enabled(app) || notch::supported().is_err() {
        return;
    }
    // It may have become ready, or been hidden, since the deadline was armed.
    if notch::readiness() != Readiness::TimedOut {
        return;
    }
    log::warn!("entry points: the notch is not ready or stopped beating; the tray icon stays");
    // A page that stopped beating no longer counts as ready: its next
    // `notch_ready` is a recovery that comes through `apply`.
    notch::lapse();
    lock_watchdog().give_up();
    run(app);
}

fn set_tray_visible(app: &AppHandle, visible: bool) {
    let Some(tray) = app.tray_by_id(tray_menu::TRAY_ID) else {
        return;
    };
    if let Err(error) = tray.set_visible(visible) {
        log::warn!("entry points: could not set the tray icon's visibility: {error}");
    }
}

/// Whether the dock icon is currently shown. Tauri starts Regular, and the
/// policy is only touched when it has to change, to avoid a dock flash.
#[cfg(target_os = "macos")]
static MACOS_REGULAR: AtomicBool = AtomicBool::new(true);

#[cfg(target_os = "macos")]
fn set_macos_regular(app: &AppHandle, regular: bool) {
    if MACOS_REGULAR.swap(regular, Ordering::SeqCst) == regular {
        return;
    }
    let policy = if regular {
        tauri::ActivationPolicy::Regular
    } else {
        tauri::ActivationPolicy::Accessory
    };
    if let Err(error) = app.set_activation_policy(policy) {
        log::warn!("entry points: could not change the activation policy: {error}");
        MACOS_REGULAR.store(!regular, Ordering::SeqCst);
    }
}

// ── Watchdog ────────────────────────────────────────────────────────────────

/// How often the notch is re-checked while nothing has changed.
const WATCHDOG_INTERVAL: Duration = Duration::from_secs(30);
/// Pause after a monitor change before re-checking, so a burst of move events
/// (including the ones the re-check itself causes) is one check.
const WATCHDOG_DEBOUNCE: Duration = Duration::from_millis(400);
/// Failed re-checks in a row after which the notch is given up on.
const MAX_FAILURES: u8 = 2;

/// What a re-check led to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WatchStep {
    /// The notch is where it should be.
    Healthy,
    /// It failed once; try again next time.
    Retry,
    /// It failed twice in a row: stop showing it and bring the tray back.
    GiveUp(NotchReason),
}

/// Counts failed re-checks. Pure.
#[derive(Debug)]
pub struct Watchdog {
    failures: u8,
}

impl Watchdog {
    pub const fn new() -> Self {
        Self { failures: 0 }
    }

    pub fn record(&mut self, result: Result<(), NotchReason>) -> WatchStep {
        match result {
            Ok(()) => {
                self.failures = 0;
                WatchStep::Healthy
            }
            Err(reason) => {
                self.failures = self.failures.saturating_add(1);
                if self.failures >= MAX_FAILURES {
                    WatchStep::GiveUp(reason)
                } else {
                    WatchStep::Retry
                }
            }
        }
    }

    /// Give up now, without waiting for a second failure.
    pub fn give_up(&mut self) {
        self.failures = MAX_FAILURES;
    }

    /// Given up: no more re-checks until [`Watchdog::reset`].
    pub fn gave_up(&self) -> bool {
        self.failures >= MAX_FAILURES
    }

    pub fn reset(&mut self) {
        self.failures = 0;
    }
}

impl Default for Watchdog {
    fn default() -> Self {
        Self::new()
    }
}

static WATCHDOG: Mutex<Watchdog> = Mutex::new(Watchdog::new());
static WATCHDOG_STARTED: AtomicBool = AtomicBool::new(false);
static WAKE: Notify = Notify::const_new();

fn lock_watchdog() -> MutexGuard<'static, Watchdog> {
    WATCHDOG
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// Start the watchdog: one task, once. It re-checks every 30 seconds and
/// whenever [`wake_watchdog`] says the notch's monitor changed.
pub fn start_watchdog(app: &AppHandle) {
    if WATCHDOG_STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::select! {
                () = tokio::time::sleep(WATCHDOG_INTERVAL) => {}
                () = WAKE.notified() => tokio::time::sleep(WATCHDOG_DEBOUNCE).await,
            }
            let handle = app.clone();
            if let Err(error) = app.run_on_main_thread(move || watchdog_tick(&handle)) {
                log::warn!("entry points: the watchdog could not run a check: {error}");
            }
        }
    });
}

/// The notch moved or its display's scale changed: re-check soon.
pub fn wake_watchdog() {
    WAKE.notify_one();
}

/// One re-check. Main thread.
fn watchdog_tick(app: &AppHandle) {
    // Hidden on purpose while a quit waits for a login to be saved.
    if crate::oauth_refresh::is_quitting() {
        return;
    }
    // A drag moves the window on purpose; re-placing it now would fight the cursor.
    if notch::is_dragging() {
        return;
    }
    // Off, or unsupported: nothing to keep alive, and `apply` already did the rest.
    if !notch::notch_enabled(app) || notch::supported().is_err() {
        return;
    }
    if lock_watchdog().gave_up() {
        return;
    }
    let result = notch::revalidate(app);
    let step = lock_watchdog().record(result);
    if let WatchStep::GiveUp(reason) = step {
        log::warn!("entry points: giving up on the notch ({reason:?}); the tray icon stays");
    }
    // After a failure the notch is not confirmed, so this brings the tray back.
    run(app);
}

// ── The notch's native menu ─────────────────────────────────────────────────

/// Ids of the notch menu's items. Distinct from the tray menu's, and prefixed
/// so the tray handler can tell them apart.
pub mod menu_ids {
    pub const PREFIX: &str = "notch-menu:";
    pub const OPEN: &str = "notch-menu:open";
    pub const SETTINGS: &str = "notch-menu:settings";
    pub const HIDE: &str = "notch-menu:hide";
    pub const QUIT: &str = "notch-menu:quit";
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NotchMenuAction {
    Open,
    Settings,
    Hide,
    Quit,
}

/// Whether a menu event came from the notch menu.
pub fn is_notch_menu_id(id: &str) -> bool {
    id.starts_with(menu_ids::PREFIX)
}

pub fn notch_menu_action(id: &str) -> Option<NotchMenuAction> {
    match id {
        menu_ids::OPEN => Some(NotchMenuAction::Open),
        menu_ids::SETTINGS => Some(NotchMenuAction::Settings),
        menu_ids::HIDE => Some(NotchMenuAction::Hide),
        menu_ids::QUIT => Some(NotchMenuAction::Quit),
        _ => None,
    }
}

const NO_ACCEL: Option<&str> = None;

/// Open CC Logins · Settings │ Use the icon near the clock │ Quit.
pub fn build_notch_menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let open = MenuItem::with_id(app, menu_ids::OPEN, "Open CC Logins", true, NO_ACCEL)?;
    let settings = MenuItem::with_id(app, menu_ids::SETTINGS, "Settings", true, NO_ACCEL)?;
    let hide = MenuItem::with_id(
        app,
        menu_ids::HIDE,
        "Use the icon near the clock",
        true,
        NO_ACCEL,
    )?;
    let quit = MenuItem::with_id(app, menu_ids::QUIT, "Quit", true, NO_ACCEL)?;
    let first_separator = PredefinedMenuItem::separator(app)?;
    let second_separator = PredefinedMenuItem::separator(app)?;
    let items: [&dyn IsMenuItem<Wry>; 6] = [
        &open,
        &settings,
        &first_separator,
        &hide,
        &second_separator,
        &quit,
    ];
    Menu::with_items(app, &items)
}

/// Do what a notch menu item says. Ignores any id that is not the notch
/// menu's, so it can be registered app-wide next to the tray's handler. Main
/// thread (menu events arrive there).
pub fn handle_menu_event(app: &AppHandle, id: &str) {
    match notch_menu_action(id) {
        None => {}
        Some(NotchMenuAction::Open) => commands::open_main_window(app, None),
        Some(NotchMenuAction::Settings) => {
            commands::open_main_window(app, Some(MainView::Settings));
        }
        Some(NotchMenuAction::Hide) => hide_notch(app),
        Some(NotchMenuAction::Quit) => app.exit(0),
    }
}

/// "Use the icon near the clock": turn the setting off through the notch-only path (an armed
/// auto-switch is not disturbed), tell every window, and let [`apply`] bring
/// the tray back. The notch comes back from Settings only (D3c).
fn hide_notch(app: &AppHandle) {
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };
    match state
        .settings
        .set_notch(Some(false), None, chrono::Utc::now())
    {
        Ok(snapshot) => {
            if let Err(error) = app.emit(SETTINGS_UPDATED_EVENT, snapshot) {
                log::warn!("entry points: could not announce the hidden notch: {error}");
            }
        }
        Err(error) => {
            log::warn!("entry points: could not hide the notch: {error}");
            return;
        }
    }
    apply(app);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn inputs(bits: u8) -> Inputs {
        Inputs {
            notch_enabled: bits & 1 != 0,
            notch_supported: bits & 2 != 0,
            notch_confirmed: bits & 4 != 0,
            main_visible: bits & 8 != 0,
        }
    }

    // ── the deadline slot (B1) ──────────────────────────────────────────────

    #[test]
    fn only_one_task_watches_at_a_time() {
        let mut slot = DeadlineSlot::new();

        assert!(slot.arm(), "the first ask starts the task");
        assert!(!slot.arm(), "the second finds it running");
        slot.release();
        assert!(slot.arm(), "after it let go, a new ask starts another");
    }

    #[test]
    fn a_task_with_nothing_left_lets_go_and_the_next_ask_starts_a_new_one() {
        let mut slot = DeadlineSlot::new();
        assert!(slot.arm());

        assert!(slot.release_unless(|| false));

        assert!(slot.arm());
    }

    #[test]
    fn a_reload_that_lands_as_the_old_task_decides_to_stop_is_still_watched() {
        // The old task read "ready" and is about to stop. The page reloads: the
        // state is reset, then `apply` asks for a watch and finds the old
        // task's slot taken, so it starts none.
        let mut slot = DeadlineSlot::new();
        assert!(slot.arm());

        let reloaded = true; // the reset
        let asked_for_a_watch = slot.arm(); // apply's ask, before the task lets go
        let released = slot.release_unless(|| reloaded);

        assert!(!asked_for_a_watch, "the old task owns the slot");
        assert!(!released, "so it must keep it and look again");
        assert!(!slot.arm(), "and still nobody else starts one");
    }

    #[test]
    fn a_reload_that_lands_after_the_old_task_let_go_gets_its_own_task() {
        let mut slot = DeadlineSlot::new();
        assert!(slot.arm());

        assert!(slot.release_unless(|| false));
        // The reset, then apply's ask.
        assert!(slot.arm());
    }

    #[test]
    fn a_task_that_timed_out_lets_go_before_it_gives_up() {
        let mut slot = DeadlineSlot::new();
        assert!(slot.arm());

        slot.release();

        // A new load while the give-up is queued can start its own deadline.
        assert!(slot.arm());
    }

    // ── the deadline task and its wake (R2) ─────────────────────────────────

    use crate::notch::{HB_TIMEOUT, READY_DEADLINE};

    #[test]
    fn the_task_sleeps_to_the_next_deadline_and_stops_when_there_is_none() {
        let slack = DEADLINE_SLACK;
        assert_eq!(
            Watch::next(Readiness::Pending(Duration::from_secs(3)), None),
            Watch::Sleep(Duration::from_secs(3) + slack)
        );
        assert_eq!(
            Watch::next(Readiness::Ready, Some(Duration::from_secs(80))),
            Watch::Sleep(Duration::from_secs(80) + slack)
        );
        assert_eq!(Watch::next(Readiness::Ready, None), Watch::Done);
        assert_eq!(Watch::next(Readiness::NotWaiting, None), Watch::Done);
        assert_eq!(Watch::next(Readiness::TimedOut, None), Watch::GiveUp);
    }

    /// A page shown with its last beat at `beat`; a reload at `reloaded` makes
    /// it a page that has five seconds. Time is tokio's, so tests can pause it.
    struct Page {
        beat: tokio::time::Instant,
        reloaded: Option<tokio::time::Instant>,
    }

    impl Page {
        fn look(&self) -> (Readiness, Option<Duration>) {
            let now = tokio::time::Instant::now();
            match self.reloaded {
                Some(at) => {
                    let waited = now.saturating_duration_since(at);
                    (notch::readiness_after(false, Some(waited)), None)
                }
                None => {
                    let left = (self.beat + HB_TIMEOUT).saturating_duration_since(now);
                    if left.is_zero() {
                        (Readiness::TimedOut, None)
                    } else {
                        (Readiness::Ready, Some(left))
                    }
                }
            }
        }
    }

    #[tokio::test(start_paused = true)]
    async fn a_wake_ends_a_long_sleep_at_once() {
        let wake = Notify::new();
        let started = tokio::time::Instant::now();
        let page = std::sync::Mutex::new(Page {
            beat: started,
            reloaded: None,
        });

        let reload = async {
            tokio::time::sleep(Duration::from_secs(10)).await;
            // The page reloads with the task asleep to the 90 s deadline.
            page.lock().unwrap().reloaded = Some(tokio::time::Instant::now());
            wake.notify_one();
        };
        let watching = watch_until_decided(|| page.lock().unwrap().look(), &wake);

        let (step, ()) = tokio::join!(watching, reload);

        // It looked again at the wake (10 s), not at 90 s, and gave up when the
        // new page's five seconds were over.
        assert_eq!(step, Watch::GiveUp);
        let took = started.elapsed();
        let expected = Duration::from_secs(10) + READY_DEADLINE;
        assert!(took >= expected, "{took:?}");
        assert!(took < expected + Duration::from_secs(1), "{took:?}");
    }

    #[tokio::test(start_paused = true)]
    async fn the_deadline_task_wakes_on_a_reload_and_gives_up_after_five_seconds() {
        let wake = Notify::new();
        let started = tokio::time::Instant::now();
        // The page just beat: the task sleeps for the whole 90 s.
        let page = std::sync::Mutex::new(Page {
            beat: started,
            reloaded: None,
        });

        let reload = async {
            tokio::time::sleep(Duration::from_secs(1)).await;
            page.lock().unwrap().reloaded = Some(tokio::time::Instant::now());
            wake.notify_one();
        };
        let watching = watch_until_decided(|| page.lock().unwrap().look(), &wake);

        let (step, ()) = tokio::join!(watching, reload);

        assert_eq!(step, Watch::GiveUp);
        assert!(
            started.elapsed() < Duration::from_secs(10),
            "{:?}",
            started.elapsed(),
        );
    }

    #[tokio::test(start_paused = true)]
    async fn without_a_wake_the_task_sleeps_to_the_beat_deadline() {
        let wake = Notify::new();
        let started = tokio::time::Instant::now();
        let page = Page {
            beat: started,
            reloaded: None,
        };

        let step = watch_until_decided(|| page.look(), &wake).await;

        assert_eq!(step, Watch::GiveUp);
        assert!(started.elapsed() >= HB_TIMEOUT);
    }

    #[tokio::test(start_paused = true)]
    async fn a_wake_that_changed_nothing_costs_one_more_look() {
        let wake = Notify::new();
        let started = tokio::time::Instant::now();
        let page = Page {
            beat: started,
            reloaded: None,
        };
        wake.notify_one(); // a spare permit from a wake nobody slept through

        let step = watch_until_decided(|| page.look(), &wake).await;

        assert_eq!(step, Watch::GiveUp);
        assert!(
            started.elapsed() >= HB_TIMEOUT,
            "it went back to sleep to the same deadline",
        );
    }

    // ── decide ──────────────────────────────────────────────────────────────

    #[test]
    fn the_app_is_never_left_without_an_entry_point_in_any_of_the_16_cases() {
        for bits in 0..16 {
            let i = inputs(bits);
            let o = decide(i);

            assert!(
                o.tray_visible || (i.notch_enabled && i.notch_supported && i.notch_confirmed),
                "no entry point for {i:?}"
            );
        }
    }

    #[test]
    fn the_tray_is_hidden_exactly_when_the_notch_is_enabled_supported_and_confirmed() {
        for bits in 0..16 {
            let i = inputs(bits);
            let o = decide(i);

            assert_eq!(
                !o.tray_visible,
                i.notch_enabled && i.notch_supported && i.notch_confirmed,
                "{i:?}"
            );
        }
    }

    #[test]
    fn the_notch_is_tried_whenever_it_is_enabled_and_supported() {
        for bits in 0..16 {
            let i = inputs(bits);

            assert_eq!(
                decide(i).show_notch,
                i.notch_enabled && i.notch_supported,
                "{i:?}"
            );
        }
    }

    #[test]
    fn the_dock_icon_is_shown_unless_the_notch_is_active_and_the_main_window_is_closed() {
        for bits in 0..16 {
            let i = inputs(bits);
            let notch_active = i.notch_enabled && i.notch_supported && i.notch_confirmed;

            assert_eq!(
                decide(i).macos_regular,
                !notch_active || i.main_visible,
                "{i:?}"
            );
        }
    }

    #[test]
    fn a_shown_but_unconfirmed_notch_keeps_the_tray() {
        let o = decide(Inputs {
            notch_enabled: true,
            notch_supported: true,
            notch_confirmed: false,
            main_visible: false,
        });

        assert!(o.show_notch);
        assert!(o.tray_visible);
        assert!(o.macos_regular);
    }

    #[test]
    fn a_confirmed_notch_hides_the_tray_and_the_dock_icon() {
        let o = decide(Inputs {
            notch_enabled: true,
            notch_supported: true,
            notch_confirmed: true,
            main_visible: false,
        });

        assert!(o.show_notch);
        assert!(!o.tray_visible);
        assert!(!o.macos_regular);
    }

    #[test]
    fn opening_the_main_window_brings_the_dock_icon_back_but_not_the_tray() {
        let o = decide(Inputs {
            notch_enabled: true,
            notch_supported: true,
            notch_confirmed: true,
            main_visible: true,
        });

        assert!(!o.tray_visible);
        assert!(o.macos_regular);
    }

    #[test]
    fn wayland_and_a_disabled_notch_both_leave_the_tray_alone() {
        let wayland = decide(Inputs {
            notch_enabled: true,
            notch_supported: false,
            notch_confirmed: true,
            main_visible: false,
        });
        let off = decide(Inputs {
            notch_enabled: false,
            notch_supported: true,
            notch_confirmed: true,
            main_visible: false,
        });

        for o in [wayland, off] {
            assert!(!o.show_notch);
            assert!(o.tray_visible);
            assert!(o.macos_regular);
        }
    }

    // ── watchdog ────────────────────────────────────────────────────────────

    #[test]
    fn one_failed_check_retries_and_two_in_a_row_give_up() {
        let mut watchdog = Watchdog::new();

        assert_eq!(
            watchdog.record(Err(NotchReason::Offscreen)),
            WatchStep::Retry
        );
        assert!(!watchdog.gave_up());
        assert_eq!(
            watchdog.record(Err(NotchReason::ShowFailed)),
            WatchStep::GiveUp(NotchReason::ShowFailed)
        );
        assert!(watchdog.gave_up());
    }

    #[test]
    fn a_healthy_check_between_failures_starts_the_count_over() {
        let mut watchdog = Watchdog::new();

        assert_eq!(
            watchdog.record(Err(NotchReason::Offscreen)),
            WatchStep::Retry
        );
        assert_eq!(watchdog.record(Ok(())), WatchStep::Healthy);
        assert_eq!(
            watchdog.record(Err(NotchReason::Offscreen)),
            WatchStep::Retry
        );
        assert!(!watchdog.gave_up());
    }

    #[test]
    fn a_reset_forgives_a_given_up_watchdog() {
        let mut watchdog = Watchdog::new();
        watchdog.record(Err(NotchReason::NoMonitor));
        watchdog.record(Err(NotchReason::NoMonitor));
        assert!(watchdog.gave_up());

        watchdog.reset();

        assert!(!watchdog.gave_up());
        assert_eq!(watchdog.record(Ok(())), WatchStep::Healthy);
    }

    #[test]
    fn a_given_up_watchdog_stays_given_up_on_further_failures() {
        let mut watchdog = Watchdog::new();
        for _ in 0..5 {
            watchdog.record(Err(NotchReason::Offscreen));
        }

        assert!(watchdog.gave_up());
        assert_eq!(
            watchdog.record(Err(NotchReason::Offscreen)),
            WatchStep::GiveUp(NotchReason::Offscreen)
        );
    }

    #[test]
    fn giving_up_at_once_needs_no_second_failure_and_a_reset_forgives_it() {
        let mut watchdog = Watchdog::new();

        watchdog.give_up();

        assert!(watchdog.gave_up());
        watchdog.reset();
        assert!(!watchdog.gave_up());
    }

    // ── menu ids ────────────────────────────────────────────────────────────

    #[test]
    fn every_menu_id_maps_to_its_action() {
        assert_eq!(
            notch_menu_action("notch-menu:open"),
            Some(NotchMenuAction::Open)
        );
        assert_eq!(
            notch_menu_action("notch-menu:settings"),
            Some(NotchMenuAction::Settings)
        );
        assert_eq!(
            notch_menu_action("notch-menu:hide"),
            Some(NotchMenuAction::Hide)
        );
        assert_eq!(
            notch_menu_action("notch-menu:quit"),
            Some(NotchMenuAction::Quit)
        );
        assert_eq!(notch_menu_action("notch-menu:other"), None);
        assert_eq!(notch_menu_action("quit"), None);
    }

    #[test]
    fn the_notch_menu_and_the_tray_menu_never_share_an_id() {
        let notch_ids = [
            menu_ids::OPEN,
            menu_ids::SETTINGS,
            menu_ids::HIDE,
            menu_ids::QUIT,
        ];
        let tray_ids = [
            tray_menu::ids::QUOTA,
            tray_menu::ids::OPEN,
            tray_menu::ids::QUIT,
        ];

        for id in notch_ids {
            assert!(is_notch_menu_id(id), "{id}");
            assert!(!tray_ids.contains(&id), "{id}");
            assert!(!id.starts_with(tray_menu::ids::ACCOUNT_PREFIX), "{id}");
        }
        for id in tray_ids {
            assert!(!is_notch_menu_id(id), "{id}");
        }
        assert!(!is_notch_menu_id(&tray_menu::account_item_id(3)));
    }
}
