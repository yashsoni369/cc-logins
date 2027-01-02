//! The notch: a small always-on-top window docked to the right edge of the
//! primary monitor.
//!
//! This module owns the window's geometry, its size modes, dragging it along
//! the edge, and the status the UI and the main window read. It does **not**
//! decide whether the tray icon is shown (that is `entry_points`) and it
//! registers nothing: `lib.rs` lists the commands below and declares the
//! module.
//!
//! Rules that hold everywhere in here:
//!
//! - The notch is never focused. No `set_focus`, and never
//!   `linux::nudge_window`, which focuses and resizes (R9, R13).
//! - Geometry is the pure [`notch_rect`] plus a handful of small pure helpers,
//!   all unit-tested without a window. Everything that touches a real window
//!   is a thin layer around them.
//! - A shown notch is not trusted until its page says `notch_ready` (C1): a
//!   transparent window passes every geometry check even when nothing was
//!   drawn, so the tray icon stays until that call arrives, and comes back if
//!   it does not arrive within [`READY_DEADLINE`]. The page repeats the call
//!   every [`HB_INTERVAL`] (C1b), and the tray comes back too if the beats stop
//!   for [`HB_TIMEOUT`]: a page that died after drawing leaves a frozen notch.
//! - The position is saved as a fraction of the travel range, once per drag or
//!   nudge burst, through the notch-only settings path so it never cancels an
//!   armed auto-switch (S1).
//! - Functions that change the window do not emit [`STATUS_EVENT`] themselves
//!   unless they are commands; the caller (`entry_points::apply`) emits once
//!   after it has decided what the tray does.

use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex, MutexGuard,
};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewWindow};

use crate::{
    commands::{AppState, IpcError},
    entry_points,
    settings::SETTINGS_UPDATED_EVENT,
};

/// Label of the notch window in `tauri.conf.json`.
pub const NOTCH_LABEL: &str = "notch";
/// Emitted to every window, with a [`NotchStatus`], whenever the status changes.
pub const STATUS_EVENT: &str = "notch://status";
/// Emitted to the notch window on macOS only, with `{ inside, overGrip }`
/// (both booleans): the pointer entered or left it, or moved on or off its
/// bottom 18 logical px, the grip. A window of an inactive app gets no hover
/// events there, so Rust watches the cursor instead (R14).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub const POINTER_EVENT: &str = "notch://pointer";

/// Emitted to every window, with no payload, once the notch's native menu has
/// gone away (an item was chosen or it was dismissed). The notch UI uses it to
/// leave the state it held while the menu was open.
pub const MENU_CLOSED_EVENT: &str = "notch://menu-closed";

/// How long a shown notch may take to report ready (`notch_ready`) before it
/// counts as failed: the tray icon stays and the status says `showFailed`.
pub const READY_DEADLINE: Duration = Duration::from_secs(5);

/// How often the notch's page repeats `notch_ready` while it is mounted (the
/// heartbeat, C1b). The page is the only side that knows it is still alive.
pub const HB_INTERVAL: Duration = Duration::from_secs(10);
/// How long a shown notch may go without a beat before it counts as failed:
/// the tray icon comes back and the status says `showFailed`. Nine beats: a
/// browser engine may throttle the timers of a window it considers hidden
/// (WebKit aligns them to 1 s, Chromium to 1 min after five minutes), and a
/// healthy idle notch must never false-alarm (research-fix-r.md). The wait
/// starts again from each show, so a page that was suspended while hidden gets
/// one full timeout to resume.
pub const HB_TIMEOUT: Duration = Duration::from_secs(90);

/// Logical widths of the three sizes. The height is whatever the content needs.
const WIDTH_COLLAPSED: f64 = 76.0;
const WIDTH_PEEK: f64 = 320.0;
const WIDTH_EXPANDED: f64 = 320.0;
/// Logical px kept clear above and below the notch, so it never touches a
/// screen corner or sits under the taskbar's rounded edge.
const EDGE_MARGIN: f64 = 8.0;
/// Height of the drag grip row, in logical px. Mirrors `.ngrip { height }` in
/// `src/styles/notch.css`; `src/lib/notchGeometry.test.ts` fails if they differ.
const GRIP_HEIGHT: f64 = 18.0;
/// From the shell's top to the bottom of the collapsed notch's rings. Mirrors
/// `.ntab { padding-top }` and the 48 px dial in `Rings.tsx`.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const RINGS_BOTTOM: f64 = 13.0 + 48.0;
/// Height of the curved shell's top and bottom shoulders. Mirrors `--sh` in
/// `notch.css`, which is the same in every size.
const CURVED_SHOULDER: f64 = 16.0;
/// How far the bottom shoulder tucks under the shell (`margin-top: -0.5px`).
const CURVED_SHOULDER_OVERLAP: f64 = 0.5;
/// The square shell's border, which the grip sits above. Mirrors
/// `.notch-shell { border: 1px }` for `data-shape="square"`.
const SQUARE_BORDER: f64 = 1.0;
/// The collapsed notch with a few accounts (rings, number, small meters, grip
/// and shoulders): its height before the UI reports its own.
const DEFAULT_CONTENT_HEIGHT: f64 = 181.0;

/// Logical px from the right edge within which the macOS pointer watch polls
/// at its fast rate.
const POINTER_NEAR_EDGE: f64 = 78.0;
#[cfg(target_os = "macos")]
const POINTER_POLL_NEAR: std::time::Duration = std::time::Duration::from_millis(100);
#[cfg(target_os = "macos")]
const POINTER_POLL_IDLE: std::time::Duration = std::time::Duration::from_millis(500);

// ── Types shared with the UI ────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum NotchMode {
    /// 76 px: the account in use, one ring and one line per limit, and the grip.
    Collapsed,
    /// 320 px: the list of accounts, opened by a hover or a planned switch.
    Peek,
    /// 320 px: the same list, opened by a click, with the focus.
    Expanded,
}

impl NotchMode {
    fn logical_width(self) -> f64 {
        match self {
            Self::Collapsed => WIDTH_COLLAPSED,
            Self::Peek => WIDTH_PEEK,
            Self::Expanded => WIDTH_EXPANDED,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum NotchShape {
    /// Transparent, with curved shoulders. macOS and Windows.
    Curved,
    /// Opaque rectangle. Linux, where a transparent window is not reliable.
    Square,
}

/// Why the notch is not the surface right now.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum NotchReason {
    /// The user turned it off.
    Disabled,
    /// A Wayland session cannot pin a window to a screen edge.
    Wayland,
    /// No primary monitor to dock to.
    NoMonitor,
    /// The window could not be shown or placed.
    ShowFailed,
    /// Shown, but not inside the primary monitor's work area.
    Offscreen,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NotchStatus {
    /// This session can show a notch at all.
    pub supported: bool,
    /// The setting is on.
    pub enabled: bool,
    /// Shown **and** confirmed inside the work area. Only then may the tray
    /// icon go away.
    pub active: bool,
    pub reason: Option<NotchReason>,
    pub shape: NotchShape,
    /// Fraction of the travel range, `None` = centred.
    pub offset: Option<f64>,
    pub mode: NotchMode,
}

/// A keyboard step on the grip.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum NudgeStep {
    Up,
    Down,
    PageUp,
    PageDown,
    Home,
    End,
}

/// The `notch://pointer` payload: `{ inside, overGrip, overRings }`.
#[cfg(target_os = "macos")]
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PointerPayload {
    inside: bool,
    /// Inside, and within the bottom 18 logical px: the grip.
    over_grip: bool,
    /// No lower than the collapsed notch's rings, the part that opens the peek.
    over_rings: bool,
}

// ── Pure geometry ───────────────────────────────────────────────────────────

/// A rectangle in physical pixels. Tauri's `Monitor::work_area()` is converted
/// into this at the edge so none of the maths needs a Tauri type.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PhysicalRect {
    pub x: i32,
    pub y: i32,
    pub w: u32,
    pub h: u32,
}

impl PhysicalRect {
    fn right(&self) -> i64 {
        i64::from(self.x) + i64::from(self.w)
    }

    fn bottom(&self) -> i64 {
        i64::from(self.y) + i64::from(self.h)
    }

    /// Whether the two share at least one pixel.
    fn intersects(&self, other: &Self) -> bool {
        i64::from(self.x) < other.right()
            && i64::from(other.x) < self.right()
            && i64::from(self.y) < other.bottom()
            && i64::from(other.y) < self.bottom()
    }

    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    fn contains(&self, x: f64, y: f64) -> bool {
        (f64::from(self.x)..self.right() as f64).contains(&x)
            && (f64::from(self.y)..self.bottom() as f64).contains(&y)
    }
}

/// A scale factor that is safe to multiply by. Anything not finite and
/// positive is treated as 1.
fn sane_scale(scale: f64) -> f64 {
    if scale.is_finite() && scale > 0.0 {
        scale
    } else {
        1.0
    }
}

fn clamp_to_i32(value: i64) -> i32 {
    value.clamp(i64::from(i32::MIN), i64::from(i32::MAX)) as i32
}

/// The lowest and highest `y` the window's top edge may take: 8 logical px
/// inside the work area at both ends. `bottom <= top` when the window leaves
/// no room to move.
fn travel(work: PhysicalRect, scale: f64, height: u32) -> (i64, i64) {
    let margin = (EDGE_MARGIN * scale).round() as i64;
    let top = i64::from(work.y) + margin;
    let bottom = work.bottom() - margin - i64::from(height);
    (top, bottom)
}

/// `y` of the window's top edge for a saved offset. `None` centres. Offsets
/// outside `0..=1` are clamped; when there is no room to move the notch is
/// centred whatever the offset says.
fn y_for_offset(work: PhysicalRect, scale: f64, height: u32, offset: Option<f64>) -> i32 {
    let (top, bottom) = travel(work, scale, height);
    let y = if bottom <= top {
        i64::from(work.y) + (i64::from(work.h) - i64::from(height)) / 2
    } else {
        let fraction = offset
            .filter(|offset| offset.is_finite())
            .map_or(0.5, |offset| offset.clamp(0.0, 1.0));
        top + ((bottom - top) as f64 * fraction).round() as i64
    };
    clamp_to_i32(y)
}

/// The inverse of [`y_for_offset`]: the offset a window top at `y` stands for,
/// clamped to `0.0..=1.0`. A window with no room to move reads as centred.
fn offset_for_y(work: PhysicalRect, scale: f64, height: u32, y: f64) -> f64 {
    let (top, bottom) = travel(work, scale, height);
    if bottom <= top || !y.is_finite() {
        return 0.5;
    }
    ((y - top as f64) / (bottom - top) as f64).clamp(0.0, 1.0)
}

/// Where the notch goes, in physical pixels.
///
/// `work` is the primary monitor's work area (so a taskbar on the right edge
/// is respected), `content_h` the height the UI asked for in logical px. The
/// window is as wide as `mode` says, flush with the right edge of `work`, and
/// at most 16 logical px shorter than the work area. Its `y` follows `offset`
/// over the travel range, `None` meaning centred.
pub fn notch_rect(
    work: PhysicalRect,
    scale: f64,
    mode: NotchMode,
    content_h: f64,
    offset: Option<f64>,
) -> PhysicalRect {
    let scale = sane_scale(scale);
    let content_h = if content_h.is_finite() {
        content_h
    } else {
        DEFAULT_CONTENT_HEIGHT
    };

    let w = ((mode.logical_width() * scale).round() as u32).clamp(1, work.w.max(1));
    let max_h = (f64::from(work.h) - 2.0 * (EDGE_MARGIN * scale).round()).max(1.0);
    let h = (content_h * scale).round().clamp(1.0, max_h) as u32;

    PhysicalRect {
        x: clamp_to_i32(work.right() - i64::from(w)),
        y: y_for_offset(work, scale, h, offset),
        w,
        h,
    }
}

/// The offset after one keyboard step on the grip. Up/Down move 2 %,
/// PageUp/PageDown 10 %, Home and End jump to the ends. A centred notch
/// (`None`) steps from the middle. Always within `0.0..=1.0`.
pub fn nudge_offset(offset: Option<f64>, step: NudgeStep) -> f64 {
    let current = offset
        .filter(|offset| offset.is_finite())
        .map_or(0.5, |offset| offset.clamp(0.0, 1.0));
    let next = match step {
        NudgeStep::Up => current - 0.02,
        NudgeStep::Down => current + 0.02,
        NudgeStep::PageUp => current - 0.10,
        NudgeStep::PageDown => current + 0.10,
        NudgeStep::Home => 0.0,
        NudgeStep::End => 1.0,
    };
    next.clamp(0.0, 1.0)
}

/// Whether a cursor at physical `x` is within [`POINTER_NEAR_EDGE`] logical px
/// of the right edge of `work`: the only place the macOS pointer watch needs
/// to poll quickly.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn near_right_edge(work: PhysicalRect, scale: f64, x: f64) -> bool {
    x >= work.right() as f64 - POINTER_NEAR_EDGE * sane_scale(scale)
}

/// Poll quickly near the edge, and while the pointer is inside so that
/// leaving is noticed at once.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn pointer_poll_fast(near_edge: bool, inside: bool) -> bool {
    near_edge || inside
}

/// Whether a cursor at physical `(x, y)` is in the last [`GRIP_HEIGHT`] logical
/// px of `rect`. For the grip of a shell that ends at the bottom of its window
/// (see [`over_drawn_grip`] for the real shells). The grip is the one part of
/// the window that must not open the peek (M4).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn over_grip(rect: PhysicalRect, scale: f64, x: f64, y: f64) -> bool {
    rect.contains(x, y) && y >= rect.bottom() as f64 - GRIP_HEIGHT * sane_scale(scale)
}

/// Logical px between the bottom of the window and the bottom of the grip, in
/// this shell. The grip is the last row of the shell, and the shell does not
/// reach the window's bottom: the curved one ends above its bottom shoulder,
/// the square one above its border (M4).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn grip_inset(shape: NotchShape) -> f64 {
    match shape {
        NotchShape::Curved => CURVED_SHOULDER - CURVED_SHOULDER_OVERLAP,
        NotchShape::Square => SQUARE_BORDER,
    }
}

/// Whether a cursor at physical `(x, y)` is on the grip *as drawn* in `shape`:
/// [`over_grip`] on the window less the part below the shell. The cursor over
/// the shoulder, which is part of the window but not of the grip, is not on it.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn over_drawn_grip(shape: NotchShape, rect: PhysicalRect, scale: f64, x: f64, y: f64) -> bool {
    let inset = (grip_inset(shape) * sane_scale(scale)).round() as u32;
    let shell = PhysicalRect {
        h: rect.h.saturating_sub(inset),
        ..rect
    };
    over_grip(shell, scale, x, y)
}

/// What one look at the cursor found.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
struct PointerReading {
    inside: bool,
    over_grip: bool,
    near_edge: bool,
}

/// Read the cursor against the notch's window and the work area. Pure.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn read_pointer(
    rect: PhysicalRect,
    work: PhysicalRect,
    scale: f64,
    x: f64,
    y: f64,
) -> PointerReading {
    PointerReading {
        inside: rect.contains(x, y),
        over_grip: over_grip(rect, scale, x, y),
        near_edge: near_right_edge(work, scale, x),
    }
}

/// [`read_pointer`] with `over_grip` taken from where the grip is drawn in
/// `shape`, not from the window's last 18 px.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn read_pointer_in_shell(
    shape: NotchShape,
    rect: PhysicalRect,
    work: PhysicalRect,
    scale: f64,
    x: f64,
    y: f64,
) -> PointerReading {
    PointerReading {
        over_grip: over_drawn_grip(shape, rect, scale, x, y),
        ..read_pointer(rect, work, scale, x, y)
    }
}

/// The part of the window the notch's content fills: the window cut to the
/// height the UI last asked for, `content_h` logical px. The shell, and so the
/// grip, is drawn at the bottom of the content, not of the window, and the
/// window is taller than the content whenever it has not caught up with a
/// shorter one (a short notch, a resize waiting out a drag) (R4). It never grows
/// the window, and a bad height means the default one.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn content_rect(rect: PhysicalRect, content_h: f64, scale: f64) -> PhysicalRect {
    let content_h = if content_h.is_finite() && content_h >= 1.0 {
        content_h
    } else {
        DEFAULT_CONTENT_HEIGHT
    };
    let h = (content_h * sane_scale(scale)).round().max(1.0) as u32;
    PhysicalRect {
        h: rect.h.min(h),
        ..rect
    }
}

/// [`read_pointer_in_shell`] on the part of the window the content fills, so
/// that the grip zone is the drawn grip of a short notch (one ring, the first
/// run's "+") and the transparent rest of a taller window is not the notch.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn read_pointer_over_content(
    shape: NotchShape,
    window: PhysicalRect,
    content_h: f64,
    work: PhysicalRect,
    scale: f64,
    x: f64,
    y: f64,
) -> PointerReading {
    let content = content_rect(window, content_h, scale);
    read_pointer_in_shell(shape, content, work, scale, x, y)
}

/// Whether a cursor at physical `y` is no lower than the rings of a collapsed
/// notch drawn in `window`. The shell starts as far from the top of the window
/// as it ends from its bottom.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn over_rings(shape: NotchShape, window: PhysicalRect, scale: f64, y: f64) -> bool {
    y <= window.y as f64 + (grip_inset(shape) + RINGS_BOTTOM) * sane_scale(scale)
}

// ── Readiness (C1) ──────────────────────────────────────────────────────────

/// Whether the notch's page has said it is ready.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Readiness {
    /// `notch_ready` arrived, the page has not started loading since, and (if
    /// it is on screen) its last beat is younger than [`HB_TIMEOUT`].
    Ready,
    /// Not ready, and nobody is waiting: the notch is hidden.
    NotWaiting,
    /// Not ready yet, with this much of the deadline left.
    Pending(Duration),
    /// Shown for [`READY_DEADLINE`] and still not ready, or ready once and
    /// silent for [`HB_TIMEOUT`] since.
    TimedOut,
}

/// Readiness from the flag and how long the notch has been waiting. Pure.
pub fn readiness_after(ready: bool, waited: Option<Duration>) -> Readiness {
    if ready {
        return Readiness::Ready;
    }
    match waited {
        None => Readiness::NotWaiting,
        Some(waited) if waited >= READY_DEADLINE => Readiness::TimedOut,
        Some(waited) => Readiness::Pending(READY_DEADLINE - waited),
    }
}

/// Readiness of a page that said it is ready, from the age of its last sign of
/// life (its last beat; a show is not one). `None` means the window is not on
/// screen, so there is nothing to wait for. Pure.
pub fn heartbeat_readiness(age: Option<Duration>) -> Readiness {
    match age {
        Some(age) if age >= HB_TIMEOUT => Readiness::TimedOut,
        _ => Readiness::Ready,
    }
}

/// Whether a re-check should count readiness as a failure. Only a timeout
/// does: a notch still within its deadline is starting up, not broken. Pure.
fn readiness_check(readiness: Readiness) -> Result<(), NotchReason> {
    match readiness {
        Readiness::TimedOut => Err(NotchReason::ShowFailed),
        Readiness::Ready | Readiness::NotWaiting | Readiness::Pending(_) => Ok(()),
    }
}

/// Why an enabled notch is not the surface, if it is not. `None` for an active
/// notch and for one still starting up. Pure.
fn status_reason(
    enabled: bool,
    supported: Result<(), NotchReason>,
    monitor: Result<(), NotchReason>,
    visible: bool,
    on_screen: bool,
    readiness: Readiness,
) -> Option<NotchReason> {
    if !enabled {
        return Some(NotchReason::Disabled);
    }
    if let Err(reason) = supported {
        return Some(reason);
    }
    if let Err(reason) = monitor {
        return Some(reason);
    }
    if !visible {
        return Some(NotchReason::ShowFailed);
    }
    if !on_screen {
        return Some(NotchReason::Offscreen);
    }
    match readiness {
        Readiness::Ready | Readiness::Pending(_) => None,
        Readiness::NotWaiting | Readiness::TimedOut => Some(NotchReason::ShowFailed),
    }
}

// ── Showing without stealing focus (B3) ─────────────────────────────────────

/// How to bring the window up. Pure.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct ShowPlan {
    /// Call `show()`. Not on a window that is already visible: on macOS that
    /// is `makeKeyAndOrderFront`, which steals focus from whatever has it.
    show: bool,
    /// Focusable while `show()` runs. Never: the recovery show must not take
    /// focus even if the notch is expanded.
    focusable_during_show: bool,
    /// Focusable afterwards: only the expanded notch (R13).
    focusable_after: bool,
}

fn show_plan(visible: bool, mode: NotchMode) -> ShowPlan {
    ShowPlan {
        show: !visible,
        focusable_during_show: false,
        focusable_after: mode == NotchMode::Expanded,
    }
}

/// Linux draws an opaque rectangle (D5); everywhere else the shoulders curve.
fn shell_shape() -> NotchShape {
    if cfg!(target_os = "linux") {
        NotchShape::Square
    } else {
        NotchShape::Curved
    }
}

// ── State ───────────────────────────────────────────────────────────────────

struct NotchState {
    mode: NotchMode,
    /// Last content height the UI reported, in logical px.
    content_h: f64,
    /// The position in use: the saved one, or one not yet saved.
    offset: Option<f64>,
    /// `offset` was changed by a drag or nudge and is not saved yet.
    dirty: bool,
    /// Physical px between the window's top and the cursor, while dragging.
    grab: Option<f64>,
    /// A mode request that arrived mid-drag. The last one wins and is applied
    /// when the drag ends (M2).
    parked: Option<(NotchMode, f64)>,
    /// The notch's page called `notch_ready` and has not started loading again.
    ready: bool,
    /// Since when a shown, not-ready notch has been waiting for `ready`.
    waiting_since: Option<Instant>,
    /// When the notch was last shown, while it is on screen (C1b). A page that
    /// was hidden gets one full [`HB_TIMEOUT`] from here to beat again.
    shown_at: Option<Instant>,
    /// When the page last called `notch_ready` (C1b).
    last_beat: Option<Instant>,
}

impl NotchState {
    const fn new() -> Self {
        Self {
            mode: NotchMode::Collapsed,
            content_h: DEFAULT_CONTENT_HEIGHT,
            offset: None,
            dirty: false,
            grab: None,
            parked: None,
            ready: false,
            waiting_since: None,
            shown_at: None,
            last_beat: None,
        }
    }

    /// Take a mode and, if it is a real one, a content height.
    fn apply_mode(&mut self, mode: NotchMode, content_height: f64) {
        self.mode = mode;
        if content_height.is_finite() && content_height >= 1.0 {
            self.content_h = content_height;
        }
    }

    /// During a drag a resize would move the window under the cursor: keep the
    /// request instead. Returns whether it was kept (a drag is in progress).
    fn park_mode_request(&mut self, mode: NotchMode, content_height: f64) -> bool {
        if self.grab.is_none() {
            return false;
        }
        self.parked = Some((mode, content_height));
        true
    }

    /// The request kept during a drag, once the drag is over.
    fn take_parked(&mut self) -> Option<(NotchMode, f64)> {
        if self.grab.is_some() {
            return None;
        }
        self.parked.take()
    }

    /// The page started (re)loading: it is not ready until it says so. A
    /// window that is on screen starts waiting now.
    ///
    /// A reload also ends a drag the old page was holding: its `notchDragEnd`
    /// went with it, and a grab left behind would park every resize and make
    /// the watchdog skip its checks until some other drag ended (M2).
    fn page_started(&mut self, visible: bool, now: Instant) {
        self.ready = false;
        self.waiting_since = visible.then_some(now);
        self.last_beat = None;
        self.grab = None;
        self.parked = None;
    }

    fn page_ready(&mut self) {
        self.ready = true;
        self.waiting_since = None;
    }

    /// The page called `notch_ready`: ready, and alive at `now`. Returns
    /// whether the entry points need re-evaluating, which is when the page was
    /// not counted ready until now (a first call, a reload, a lapsed beat). A
    /// beat that only repeats a healthy one changes nothing and needs none.
    fn beat(&mut self, now: Instant) -> bool {
        let was_ready = self.readiness(now) == Readiness::Ready;
        self.page_ready();
        self.last_beat = Some(now);
        !was_ready
    }

    /// The window was asked to show: a page that is not ready starts waiting.
    fn shown(&mut self, now: Instant) {
        if !self.ready && self.waiting_since.is_none() {
            self.waiting_since = Some(now);
        }
        if self.shown_at.is_none() {
            self.shown_at = Some(now);
        }
    }

    fn hidden(&mut self) {
        self.grab = None;
        self.waiting_since = None;
        self.shown_at = None;
    }

    /// The beat deadline passed: stop counting the page as ready, so that its
    /// next `notch_ready` is a first one again and brings the notch back.
    fn lapsed(&mut self) {
        self.ready = false;
        self.waiting_since = None;
        self.last_beat = None;
    }

    /// How long since the page last showed a sign of life, while the window is
    /// on screen. A show is **not** a sign of life: it only says when the
    /// window came up. (A page that is ready but has no beat on record, which
    /// only a test can arrange, is dated from the show.)
    fn beat_age(&self, now: Instant) -> Option<Duration> {
        let shown = self.shown_at?;
        let alive = self.last_beat.unwrap_or(shown);
        Some(now.saturating_duration_since(alive))
    }

    /// Whether the page is ready and the window is on screen, and the evidence
    /// of life that counts ran out *before* the window was shown (the page was
    /// hidden, or silent, for [`HB_TIMEOUT`] or more). It is asked again then,
    /// and gets [`READY_DEADLINE`] from the show to answer.
    fn ran_out_before_show(&self) -> bool {
        match (self.shown_at, self.last_beat.or(self.shown_at)) {
            (Some(shown), Some(alive)) => alive
                .checked_add(HB_TIMEOUT)
                .is_some_and(|end| shown >= end),
            _ => false,
        }
    }

    fn readiness(&self, now: Instant) -> Readiness {
        if !self.ready {
            return readiness_after(
                false,
                self.waiting_since
                    .map(|since| now.saturating_duration_since(since)),
            );
        }
        let Some(age) = self.beat_age(now) else {
            // Not on screen: nothing to confirm.
            return Readiness::Ready;
        };
        if heartbeat_readiness(Some(age)) == Readiness::Ready {
            return Readiness::Ready;
        }
        if self.ran_out_before_show() {
            // Shown again after a long silence: only a new beat can confirm it,
            // and it has the five seconds of a first show to send one.
            let waited = self
                .shown_at
                .map(|shown| now.saturating_duration_since(shown));
            return readiness_after(false, waited);
        }
        // The beats stopped while the window was up.
        Readiness::TimedOut
    }

    /// For a ready, shown page: how long until its beat is overdue.
    fn beat_left(&self, now: Instant) -> Option<Duration> {
        if !self.ready {
            return None;
        }
        self.beat_age(now).map(|age| HB_TIMEOUT.saturating_sub(age))
    }
}

static STATE: Mutex<NotchState> = Mutex::new(NotchState::new());

/// A resize is being applied. `notch_set_mode` calls that arrive meanwhile are
/// dropped: the UI re-measures and asks again if the content changed (P-2).
static RESIZING: AtomicBool = AtomicBool::new(false);

#[cfg(target_os = "macos")]
static POINTER_WATCH_RUNNING: AtomicBool = AtomicBool::new(false);

fn lock_state() -> MutexGuard<'static, NotchState> {
    STATE
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// Take the saved position unless a drag or nudge has a newer unsaved one.
fn sync_offset(app: &AppHandle, state: &mut NotchState) {
    if state.dirty || state.grab.is_some() {
        return;
    }
    if let Some(app_state) = app.try_state::<AppState>() {
        state.offset = app_state.settings.snapshot().settings.notch_offset;
    }
}

/// The "Show the notch" setting. `true` when settings are not available yet.
pub fn notch_enabled(app: &AppHandle) -> bool {
    app.try_state::<AppState>()
        .is_none_or(|state| state.settings.snapshot().settings.notch_enabled)
}

fn window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window(NOTCH_LABEL)
}

/// The primary monitor's work area and scale factor.
fn primary_work_area(app: &AppHandle) -> Result<(PhysicalRect, f64), NotchReason> {
    let monitor = app
        .primary_monitor()
        .ok()
        .flatten()
        .ok_or(NotchReason::NoMonitor)?;
    let area = monitor.work_area();
    let work = PhysicalRect {
        x: area.position.x,
        y: area.position.y,
        w: area.size.width,
        h: area.size.height,
    };
    Ok((work, sane_scale(monitor.scale_factor())))
}

fn window_rect(window: &WebviewWindow) -> Option<PhysicalRect> {
    let position = window.outer_position().ok()?;
    let size = window.outer_size().ok()?;
    Some(PhysicalRect {
        x: position.x,
        y: position.y,
        w: size.width,
        h: size.height,
    })
}

/// Move and resize to `target`. Growing positions first and sizes second,
/// shrinking the other way round, so the window never spans more than the
/// larger of the two rectangles mid-way (W4). Does nothing if already there.
fn place(window: &WebviewWindow, target: PhysicalRect) -> Result<(), NotchReason> {
    let current = window_rect(window);
    if current == Some(target) {
        return Ok(());
    }
    let grow = current.is_none_or(|c| target.w > c.w || target.h > c.h);
    let position = PhysicalPosition::new(target.x, target.y);
    let size = PhysicalSize::new(target.w, target.h);
    let failed = |what: &str, error: tauri::Error| {
        log::warn!("notch: could not {what}: {error}");
        NotchReason::ShowFailed
    };
    if grow {
        window
            .set_position(position)
            .map_err(|e| failed("move the window", e))?;
        window
            .set_size(size)
            .map_err(|e| failed("resize the window", e))?;
    } else {
        window
            .set_size(size)
            .map_err(|e| failed("resize the window", e))?;
        window
            .set_position(position)
            .map_err(|e| failed("move the window", e))?;
    }
    Ok(())
}

/// Only the expanded notch takes keyboard focus; collapsed and peek must not
/// steal it from the terminal the user is typing in (R13).
///
/// macOS caveat: a non-focusable window of an inactive app still needs
/// `acceptFirstMouse` (set in `tauri.conf.json`) to take the first click, and
/// whether the expanded window then becomes key without activating the whole
/// app is only known from a real Mac.
fn apply_focusable(window: &WebviewWindow, mode: NotchMode) {
    if let Err(error) = window.set_focusable(mode == NotchMode::Expanded) {
        log::warn!("notch: could not set focusable: {error}");
    }
}

// ── Public API for entry points ─────────────────────────────────────────────

/// `Ok` when this session can show a notch at all.
pub fn supported() -> Result<(), NotchReason> {
    if crate::linux::is_wayland_session() {
        Err(NotchReason::Wayland)
    } else {
        Ok(())
    }
}

/// A drag is in progress. The watchdog must not re-place the notch meanwhile:
/// it would fight the cursor.
pub fn is_dragging() -> bool {
    lock_state().grab.is_some()
}

/// Back to the collapsed size, for a close request on the notch window (W5):
/// closing it must never make the app invisible, so it shrinks instead.
pub fn collapse(app: &AppHandle) {
    if lock_state().park_mode_request(NotchMode::Collapsed, 0.0) {
        return;
    }
    if let Err(error) = set_mode(app, NotchMode::Collapsed, 0.0) {
        log::warn!("notch: could not collapse on a close request: {error:?}");
    }
    emit_status(app);
}

/// Place the notch at the saved position in the current mode and show it,
/// without focusing it. The caller decides what that means for the tray.
pub fn show_and_place(app: &AppHandle) -> Result<(), NotchReason> {
    supported()?;
    let window = window(app).ok_or(NotchReason::ShowFailed)?;
    let (work, scale) = primary_work_area(app)?;
    let (mode, rect) = {
        let mut state = lock_state();
        sync_offset(app, &mut state);
        if let Some((mode, content_height)) = state.take_parked() {
            state.apply_mode(mode, content_height);
        }
        state.shown(Instant::now());
        let rect = notch_rect(work, scale, state.mode, state.content_h, state.offset);
        (state.mode, rect)
    };
    place(&window, rect)?;
    let plan = show_plan(window.is_visible().unwrap_or(false), mode);
    if plan.show {
        if let Err(error) = window.set_focusable(plan.focusable_during_show) {
            log::warn!("notch: could not set focusable: {error}");
        }
        window.show().map_err(|error| {
            log::warn!("notch: could not show the window: {error}");
            NotchReason::ShowFailed
        })?;
    }
    if let Err(error) = window.set_focusable(plan.focusable_after) {
        log::warn!("notch: could not set focusable: {error}");
    }
    #[cfg(target_os = "macos")]
    start_pointer_watch(app);
    Ok(())
}

/// Hide the notch. The window and its page stay alive.
pub fn hide(app: &AppHandle) {
    lock_state().hidden();
    if let Some(window) = window(app) {
        if let Err(error) = window.hide() {
            log::warn!("notch: could not hide the window: {error}");
        }
    }
}

/// The notch's page has said it is ready, and has not started loading since.
pub fn readiness() -> Readiness {
    lock_state().readiness(Instant::now())
}

/// For a ready notch on screen: how long until its next beat is overdue. The
/// deadline task sleeps exactly this long. `None` when nothing is on screen.
pub fn beat_left() -> Option<Duration> {
    lock_state().beat_left(Instant::now())
}

/// Both of the above under one lock, so that the deadline task never mixes a
/// readiness from before a reload with a beat deadline from after it.
pub fn liveness() -> (Readiness, Option<Duration>) {
    let state = lock_state();
    let now = Instant::now();
    (state.readiness(now), state.beat_left(now))
}

/// Whether a deadline is running: the notch is on screen and either waiting
/// for its first `notch_ready` or waiting for its next beat.
pub fn needs_watching() -> bool {
    let state = lock_state();
    let now = Instant::now();
    match state.readiness(now) {
        Readiness::Pending(_) | Readiness::TimedOut => true,
        Readiness::Ready => state.beat_left(now).is_some(),
        Readiness::NotWaiting => false,
    }
}

/// The beat deadline passed or the notch was given up on: its page no longer
/// counts as ready. Its next `notch_ready` is then a recovery.
pub fn lapse() {
    lock_state().lapsed();
}

/// The notch is visible **and** ready (C1) **and** overlaps the primary
/// monitor's work area. The tray icon may only go away once this is true: a
/// transparent window passes every geometry check even when its page never
/// drew anything (B1).
pub fn confirmed_visible(app: &AppHandle) -> bool {
    is_confirmed(on_screen(app), readiness())
}

/// Confirmed: on screen **and** ready. The only way the tray icon may go. Pure.
fn is_confirmed(on_screen: bool, readiness: Readiness) -> bool {
    on_screen && readiness == Readiness::Ready
}

/// The window is visible and overlaps the primary monitor's work area.
fn on_screen(app: &AppHandle) -> bool {
    let Some(window) = window(app) else {
        return false;
    };
    if !window.is_visible().unwrap_or(false) {
        return false;
    }
    let (Some(rect), Ok((work, _))) = (window_rect(&window), primary_work_area(app)) else {
        return false;
    };
    rect.intersects(&work)
}

/// One watchdog step (R3): put the notch back where it should be and report
/// whether it is on screen. A saved position that cannot be placed on screen
/// is cleared, so the next try centres.
pub fn revalidate(app: &AppHandle) -> Result<(), NotchReason> {
    if !notch_enabled(app) {
        return Err(NotchReason::Disabled);
    }
    show_and_place(app)?;
    if !on_screen(app) {
        clear_saved_offset(app);
        show_and_place(app)?;
        if !on_screen(app) {
            return Err(NotchReason::Offscreen);
        }
    }
    readiness_check(readiness())
}

pub fn status(app: &AppHandle) -> NotchStatus {
    let enabled = notch_enabled(app);
    let supported = supported();
    let (mode, offset) = {
        let mut state = lock_state();
        sync_offset(app, &mut state);
        (state.mode, state.offset)
    };
    let visible = window(app).is_some_and(|window| window.is_visible().unwrap_or(false));
    let on_screen = on_screen(app);
    let readiness = readiness();
    let active = enabled && supported.is_ok() && is_confirmed(on_screen, readiness);
    let reason = status_reason(
        enabled,
        supported,
        primary_work_area(app).map(|_| ()),
        visible,
        on_screen,
        readiness,
    );
    NotchStatus {
        supported: supported.is_ok(),
        enabled,
        active,
        reason,
        shape: shell_shape(),
        offset,
        mode,
    }
}

/// The header the UI tags a `notch_show_menu` call with: the id of that menu
/// request, a counter in the page. Sent as an invoke header, so the command's
/// arguments, and every caller that sends none, stay as they were.
pub const MENU_REQUEST_HEADER: &str = "x-notch-menu-request";

/// The id a request's [`MENU_REQUEST_HEADER`] carries, if it carries a whole
/// number. A request without one, or with anything else, has no id. Pure.
pub fn menu_request_id(header: Option<&str>) -> Option<u64> {
    header?.trim().parse().ok()
}

/// Tell the UI the native menu is gone. The payload is the id of the request
/// that opened it, or `null` for one that sent none, which is what the event
/// always carried: a UI that ignores the payload works as before. A UI that
/// reads it can tell the end of its current menu from a late one's (R5).
pub fn emit_menu_closed(app: &AppHandle, request: Option<u64>) {
    if let Err(error) = app.emit(MENU_CLOSED_EVENT, request) {
        log::warn!("notch: could not emit the menu-closed event: {error}");
    }
}

pub fn emit_status(app: &AppHandle) {
    emit(app, &status(app));
}

fn emit(app: &AppHandle, status: &NotchStatus) {
    if let Err(error) = app.emit(STATUS_EVENT, status) {
        log::warn!("notch: could not emit its status: {error}");
    }
}

/// Forget a saved position that could not be placed (add-on A7: back to the
/// centre, and the saved value is cleared too).
fn clear_saved_offset(app: &AppHandle) {
    {
        let mut state = lock_state();
        state.offset = None;
        state.dirty = false;
    }
    let Some(app_state) = app.try_state::<AppState>() else {
        return;
    };
    if app_state
        .settings
        .snapshot()
        .settings
        .notch_offset
        .is_none()
    {
        return;
    }
    match app_state
        .settings
        .set_notch(None, Some(None), chrono::Utc::now())
    {
        Ok(snapshot) => {
            if let Err(error) = app.emit(SETTINGS_UPDATED_EVENT, snapshot) {
                log::warn!("notch: could not announce the cleared position: {error}");
            }
        }
        Err(error) => log::warn!("notch: could not clear the saved position: {error}"),
    }
}

/// Save an offset changed by a drag or nudge, once, and tell every window.
fn commit_offset(app: &AppHandle, app_state: &AppState) -> Result<(), IpcError> {
    let offset = {
        let state = lock_state();
        if !state.dirty {
            return Ok(());
        }
        state.offset
    };
    let snapshot = app_state
        .settings
        .set_notch(None, Some(offset), chrono::Utc::now())?;
    lock_state().dirty = false;
    app.emit(SETTINGS_UPDATED_EVENT, snapshot)
        .map_err(internal)?;
    Ok(())
}

fn internal(error: impl std::fmt::Display) -> IpcError {
    IpcError::Internal(error.to_string())
}

fn notch_window(app: &AppHandle) -> Result<WebviewWindow, IpcError> {
    window(app).ok_or_else(|| internal("the notch window does not exist"))
}

// ── Commands ────────────────────────────────────────────────────────────────

#[tauri::command]
pub fn notch_status(app: AppHandle) -> NotchStatus {
    status(&app)
}

/// Switch size. `content_height` is what the UI measured, in logical px.
#[tauri::command]
pub fn notch_set_mode(
    app: AppHandle,
    mode: NotchMode,
    content_height: f64,
) -> Result<NotchStatus, IpcError> {
    // Mid-drag the window must not change size under the cursor: keep the
    // request and apply it when the drag ends (M2).
    if lock_state().park_mode_request(mode, content_height) {
        return Ok(status(&app));
    }
    if RESIZING.swap(true, Ordering::SeqCst) {
        return Ok(status(&app));
    }
    let applied = set_mode(&app, mode, content_height);
    RESIZING.store(false, Ordering::SeqCst);
    applied?;
    let current = status(&app);
    emit(&app, &current);
    Ok(current)
}

fn set_mode(app: &AppHandle, mode: NotchMode, content_height: f64) -> Result<(), IpcError> {
    let window = notch_window(app)?;
    let (work, scale) = primary_work_area(app)
        .map_err(|reason| internal(format!("no monitor to place the notch on ({reason:?})")))?;
    let rect = {
        let mut state = lock_state();
        sync_offset(app, &mut state);
        state.apply_mode(mode, content_height);
        notch_rect(work, scale, state.mode, state.content_h, state.offset)
    };
    place(&window, rect).map_err(|reason| internal(format!("could not resize ({reason:?})")))?;
    apply_focusable(&window, mode);
    Ok(())
}

/// The notch's UI has mounted and can be used (C1), and it says so again every
/// [`HB_INTERVAL`] while it is (C1b). Until the first call the tray icon
/// stays; once it arrives the entry points are re-evaluated, which is also how
/// a notch that was given up on comes back. A repeated call from a healthy
/// notch only refreshes the beat time.
#[tauri::command]
pub fn notch_ready(app: AppHandle) -> Result<(), IpcError> {
    let changed = lock_state().beat(Instant::now());
    if changed {
        entry_points::apply_soon(&app);
    }
    Ok(())
}

/// The notch's page started (re)loading: it is not ready until it says so.
/// `visible` is whether its window is on screen; a visible notch that reloads
/// puts the tray back at once.
///
/// The readiness reset is immediate, inside the callback. The re-check is
/// posted just after it: `run_on_main_thread` runs its closure inline when the
/// caller already is the main thread, which is where this callback runs, so
/// the check is handed to a task first and the callback has returned by the
/// time it runs. It reads the state again then, so it cannot race the reset.
pub fn page_load_started(app: &AppHandle, visible: bool) {
    lock_state().page_started(visible, Instant::now());
    if visible {
        // A task asleep on the old (up to 90 s) beat deadline must look again:
        // the new page has five seconds.
        entry_points::wake_deadline();
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            entry_points::apply_soon(&app);
        });
    }
}

/// Start a drag: remember where in the window the cursor grabbed it. The size
/// is frozen until the drag ends.
#[tauri::command]
pub fn notch_drag_start(app: AppHandle) -> Result<(), IpcError> {
    let window = notch_window(&app)?;
    let cursor = app.cursor_position().map_err(internal)?;
    let position = window.outer_position().map_err(internal)?;
    let mut state = lock_state();
    sync_offset(&app, &mut state);
    state.grab = Some(cursor.y - f64::from(position.y));
    Ok(())
}

/// Follow the cursor, vertically only, clamped to the travel range. Returns
/// the offset reached. Saves nothing.
#[tauri::command]
pub fn notch_drag_move(app: AppHandle) -> Result<f64, IpcError> {
    let grab = lock_state()
        .grab
        .ok_or_else(|| IpcError::InvalidInput("no drag is in progress".to_string()))?;
    let window = notch_window(&app)?;
    let cursor = app.cursor_position().map_err(internal)?;
    let position = window.outer_position().map_err(internal)?;
    let size = window.outer_size().map_err(internal)?;
    let (work, scale) = primary_work_area(&app)
        .map_err(|reason| internal(format!("no monitor to drag on ({reason:?})")))?;

    let offset = offset_for_y(work, scale, size.height, cursor.y - grab);
    let y = y_for_offset(work, scale, size.height, Some(offset));
    window
        .set_position(PhysicalPosition::new(position.x, y))
        .map_err(internal)?;
    let mut state = lock_state();
    state.offset = Some(offset);
    state.dirty = true;
    Ok(offset)
}

/// End a drag and save the position, once.
#[tauri::command]
pub fn notch_drag_end(
    app: AppHandle,
    app_state: tauri::State<'_, AppState>,
) -> Result<NotchStatus, IpcError> {
    lock_state().grab = None;
    let saved = commit_offset(&app, &app_state);
    flush_parked_mode(&app);
    saved?;
    let current = status(&app);
    emit(&app, &current);
    Ok(current)
}

/// Apply the mode request that arrived during the drag, if any (M2).
fn flush_parked_mode(app: &AppHandle) {
    let parked = lock_state().take_parked();
    if let Some((mode, content_height)) = parked {
        if let Err(error) = set_mode(app, mode, content_height) {
            log::warn!("notch: could not apply the resize kept during a drag: {error:?}");
        }
    }
}

/// Move one keyboard step. Returns the offset reached. Saves nothing: the UI
/// calls [`notch_commit_offset`] after the last key.
#[tauri::command]
pub fn notch_nudge(app: AppHandle, step: NudgeStep) -> Result<f64, IpcError> {
    let window = notch_window(&app)?;
    let position = window.outer_position().map_err(internal)?;
    let size = window.outer_size().map_err(internal)?;
    let (work, scale) = primary_work_area(&app)
        .map_err(|reason| internal(format!("no monitor to move on ({reason:?})")))?;

    let offset = {
        let mut state = lock_state();
        sync_offset(&app, &mut state);
        let offset = nudge_offset(state.offset, step);
        state.offset = Some(offset);
        state.dirty = true;
        offset
    };
    let y = y_for_offset(work, scale, size.height, Some(offset));
    window
        .set_position(PhysicalPosition::new(position.x, y))
        .map_err(internal)?;
    Ok(offset)
}

/// Save the position if a nudge left it unsaved.
#[tauri::command]
pub fn notch_commit_offset(
    app: AppHandle,
    app_state: tauri::State<'_, AppState>,
) -> Result<NotchStatus, IpcError> {
    commit_offset(&app, &app_state)?;
    let current = status(&app);
    emit(&app, &current);
    Ok(current)
}

// ── macOS pointer watch (R14) ───────────────────────────────────────────────

/// Start the task that reports the pointer entering and leaving the notch.
/// One task at most; it ends by itself once the notch is hidden.
///
/// Polls in every size, since an open notch must also see the pointer leave:
/// at 10 Hz when the cursor is near the right edge or inside the notch, and at
/// 2 Hz otherwise, so an idle notch costs next to nothing (P-4).
///
/// The task itself runs on the async runtime, but everything that reads
/// AppKit (the monitor list, the window, the cursor) is read in
/// [`sample_pointer`] on the main thread (B2).
#[cfg(target_os = "macos")]
fn start_pointer_watch(app: &AppHandle) {
    if POINTER_WATCH_RUNNING.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut last = (PointerReading::default(), false);
        loop {
            let delay = match sample_on_main_thread(&app).await {
                None | Some(PointerSample::Gone) => break,
                Some(PointerSample::Idle) => {
                    last = (PointerReading::default(), false);
                    POINTER_POLL_IDLE
                }
                Some(PointerSample::Reading(reading, rings)) => {
                    if reading.inside != last.0.inside
                        || reading.over_grip != last.0.over_grip
                        || (reading.inside && rings != last.1)
                    {
                        emit_pointer(&app, reading, rings);
                    }
                    last = (reading, rings);
                    if pointer_poll_fast(reading.near_edge, reading.inside) {
                        POINTER_POLL_NEAR
                    } else {
                        POINTER_POLL_IDLE
                    }
                }
            };
            tokio::time::sleep(delay).await;
        }
        POINTER_WATCH_RUNNING.store(false, Ordering::SeqCst);
    });
}

/// What one poll found.
#[cfg(target_os = "macos")]
#[derive(Debug, Clone, Copy, PartialEq)]
enum PointerSample {
    /// The notch is hidden or gone: stop watching.
    Gone,
    /// Nothing to report in this mode; look again later.
    Idle,
    /// The second value is [`over_rings`].
    Reading(PointerReading, bool),
}

/// Run [`sample_pointer`] on the main thread and wait for its plain result.
/// `None` when the app is shutting down.
#[cfg(target_os = "macos")]
async fn sample_on_main_thread(app: &AppHandle) -> Option<PointerSample> {
    let (sender, receiver) = tokio::sync::oneshot::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let _ = sender.send(sample_pointer(&handle));
    })
    .ok()?;
    receiver.await.ok()
}

/// One look at the cursor. **Main thread only**: `primary_monitor` and
/// `cursor_position` both reach `NSScreen` (tao `ns_screen`, `scale_factor`).
#[cfg(target_os = "macos")]
fn sample_pointer(app: &AppHandle) -> PointerSample {
    let Some(window) = window(app) else {
        return PointerSample::Gone;
    };
    if !window.is_visible().unwrap_or(false) {
        return PointerSample::Gone;
    }
    // In every size: an open notch folds back once the pointer has left it.
    let content_h = lock_state().content_h;
    let (Ok(cursor), Some(rect), Ok((work, scale))) = (
        app.cursor_position(),
        window_rect(&window),
        primary_work_area(app),
    ) else {
        return PointerSample::Idle;
    };
    let shape = shell_shape();
    PointerSample::Reading(
        read_pointer_over_content(shape, rect, content_h, work, scale, cursor.x, cursor.y),
        over_rings(shape, rect, scale, cursor.y),
    )
}

#[cfg(target_os = "macos")]
fn emit_pointer(app: &AppHandle, reading: PointerReading, over_rings: bool) {
    let payload = PointerPayload {
        inside: reading.inside,
        over_grip: reading.over_grip,
        over_rings,
    };
    if let Err(error) = app.emit_to(NOTCH_LABEL, POINTER_EVENT, payload) {
        log::warn!("notch: could not emit the pointer event: {error}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const FHD: PhysicalRect = PhysicalRect {
        x: 0,
        y: 0,
        w: 1920,
        h: 1040,
    };

    fn rect(x: i32, y: i32, w: u32, h: u32) -> PhysicalRect {
        PhysicalRect { x, y, w, h }
    }

    fn close(a: f64, b: f64) -> bool {
        (a - b).abs() < 1e-9
    }

    // ── notch_rect ──────────────────────────────────────────────────────────

    #[test]
    fn the_three_modes_are_flush_right_and_as_wide_as_their_mode() {
        let collapsed = notch_rect(FHD, 1.0, NotchMode::Collapsed, 204.0, None);
        let peek = notch_rect(FHD, 1.0, NotchMode::Peek, 204.0, None);
        let expanded = notch_rect(FHD, 1.0, NotchMode::Expanded, 204.0, None);

        assert_eq!(collapsed, rect(1844, 418, 76, 204));
        assert_eq!(peek, rect(1600, 418, 320, 204));
        assert_eq!(expanded, rect(1600, 418, 320, 204));
        for r in [collapsed, peek, expanded] {
            assert_eq!(r.right(), i64::from(FHD.w), "right edge must stay put");
        }
    }

    #[test]
    fn the_offset_moves_the_window_over_the_travel_range() {
        // Travel is 8 px inside the work area at both ends: 8 ..= 828.
        let at = |offset| notch_rect(FHD, 1.0, NotchMode::Collapsed, 204.0, offset).y;

        assert_eq!(at(Some(0.0)), 8);
        assert_eq!(at(Some(0.5)), 418);
        assert_eq!(at(Some(1.0)), 828);
        assert_eq!(at(Some(0.25)), 213);
        assert_eq!(at(None), 418);
    }

    #[test]
    fn an_offset_outside_the_range_is_clamped_and_a_non_finite_one_centres() {
        let at = |offset| notch_rect(FHD, 1.0, NotchMode::Collapsed, 204.0, offset).y;

        assert_eq!(at(Some(-4.0)), 8);
        assert_eq!(at(Some(9.0)), 828);
        assert_eq!(at(Some(f64::NAN)), 418);
        assert_eq!(at(Some(f64::INFINITY)), 418);
    }

    #[test]
    fn dimensions_scale_with_the_display_scale_factor() {
        let s15 = notch_rect(
            rect(0, 0, 2880, 1560),
            1.5,
            NotchMode::Collapsed,
            204.0,
            None,
        );
        let s20 = notch_rect(
            rect(0, 0, 3840, 2100),
            2.0,
            NotchMode::Collapsed,
            204.0,
            None,
        );
        let s20_top = notch_rect(
            rect(0, 0, 3840, 2100),
            2.0,
            NotchMode::Collapsed,
            204.0,
            Some(0.0),
        );

        // 76 x 204 logical, 12 px margin at 1.5, 16 px at 2.0.
        assert_eq!(s15, rect(2766, 627, 114, 306));
        assert_eq!(s20, rect(3688, 846, 152, 408));
        assert_eq!(s20_top.y, 16);
    }

    #[test]
    fn a_monitor_left_of_the_origin_keeps_its_negative_coordinates() {
        let work = rect(-1920, 0, 1920, 1040);
        let r = notch_rect(work, 1.0, NotchMode::Collapsed, 204.0, Some(0.0));

        assert_eq!(r, rect(-76, 8, 76, 204));
        assert!(r.intersects(&work));
    }

    #[test]
    fn a_work_area_above_the_origin_is_offset_by_its_own_top() {
        // A menu bar or top taskbar shifts the work area down.
        let work = rect(0, 25, 1440, 875);
        let top = notch_rect(work, 1.0, NotchMode::Collapsed, 204.0, Some(0.0));
        let bottom = notch_rect(work, 1.0, NotchMode::Collapsed, 204.0, Some(1.0));

        assert_eq!(top.y, 33);
        assert_eq!(i64::from(bottom.y) + i64::from(bottom.h), 25 + 875 - 8);
    }

    #[test]
    fn a_right_hand_taskbar_keeps_the_notch_inside_the_work_area() {
        // Monitor 1920 wide, a 60 px taskbar on the right.
        let work = rect(0, 0, 1860, 1040);
        let r = notch_rect(work, 1.0, NotchMode::Collapsed, 204.0, None);

        assert_eq!(r.x, 1784);
        assert_eq!(r.right(), 1860);
    }

    #[test]
    fn content_taller_than_the_work_area_is_capped_and_centred() {
        let r = notch_rect(FHD, 1.0, NotchMode::Expanded, 5000.0, Some(0.9));

        // 16 logical px shorter than the work area, so no room to move.
        assert_eq!(r.h, 1024);
        assert_eq!(r.y, 8);
    }

    #[test]
    fn a_tiny_work_area_is_clamped_in_both_directions_and_centred() {
        let small = rect(0, 0, 300, 100);
        let r = notch_rect(small, 1.0, NotchMode::Expanded, 204.0, Some(1.0));

        assert_eq!(r, rect(0, 8, 300, 84), "width clamped to the work area");

        let sliver = rect(0, 0, 40, 10);
        let r = notch_rect(sliver, 1.0, NotchMode::Collapsed, 204.0, Some(0.0));
        assert_eq!(r, rect(0, 4, 40, 1));
    }

    #[test]
    fn a_bad_content_height_or_scale_falls_back_instead_of_panicking() {
        let nan_h = notch_rect(FHD, 1.0, NotchMode::Collapsed, f64::NAN, None);
        let zero_h = notch_rect(FHD, 1.0, NotchMode::Collapsed, 0.0, None);
        let bad_scale = notch_rect(FHD, f64::NAN, NotchMode::Collapsed, 204.0, None);

        assert_eq!(nan_h.h, 181);
        assert_eq!(zero_h.h, 1);
        assert_eq!(bad_scale, rect(1844, 418, 76, 204));
    }

    // ── offset_for_y ────────────────────────────────────────────────────────

    #[test]
    fn offset_for_y_is_the_inverse_of_the_travel_range() {
        assert!(close(offset_for_y(FHD, 1.0, 204, 8.0), 0.0));
        assert!(close(offset_for_y(FHD, 1.0, 204, 418.0), 0.5));
        assert!(close(offset_for_y(FHD, 1.0, 204, 828.0), 1.0));
    }

    #[test]
    fn offset_for_y_clamps_a_cursor_dragged_past_either_end() {
        assert!(close(offset_for_y(FHD, 1.0, 204, -500.0), 0.0));
        assert!(close(offset_for_y(FHD, 1.0, 204, 9000.0), 1.0));
    }

    #[test]
    fn offset_for_y_reads_centred_when_there_is_no_room_or_no_cursor() {
        assert!(close(offset_for_y(FHD, 1.0, 1024, 3.0), 0.5));
        assert!(close(offset_for_y(FHD, 1.0, 204, f64::NAN), 0.5));
    }

    #[test]
    fn dragging_to_an_offset_and_placing_it_agree() {
        for y in [8.0, 100.0, 417.0, 700.0, 828.0] {
            let offset = offset_for_y(FHD, 1.0, 204, y);
            let placed = y_for_offset(FHD, 1.0, 204, Some(offset));
            assert!((f64::from(placed) - y).abs() <= 1.0, "y {y} -> {placed}");
        }
    }

    // ── nudge_offset ────────────────────────────────────────────────────────

    #[test]
    fn nudging_steps_two_and_ten_percent_from_the_middle() {
        assert!(close(nudge_offset(None, NudgeStep::Up), 0.48));
        assert!(close(nudge_offset(None, NudgeStep::Down), 0.52));
        assert!(close(nudge_offset(None, NudgeStep::PageUp), 0.40));
        assert!(close(nudge_offset(None, NudgeStep::PageDown), 0.60));
        assert!(close(nudge_offset(Some(0.3), NudgeStep::Down), 0.32));
    }

    #[test]
    fn home_and_end_jump_to_the_ends_from_anywhere() {
        assert!(close(nudge_offset(Some(0.7), NudgeStep::Home), 0.0));
        assert!(close(nudge_offset(None, NudgeStep::End), 1.0));
    }

    #[test]
    fn nudging_never_leaves_the_range() {
        assert!(close(nudge_offset(Some(0.01), NudgeStep::Up), 0.0));
        assert!(close(nudge_offset(Some(0.05), NudgeStep::PageUp), 0.0));
        assert!(close(nudge_offset(Some(0.99), NudgeStep::Down), 1.0));
        assert!(close(nudge_offset(Some(0.95), NudgeStep::PageDown), 1.0));
        assert!(close(nudge_offset(Some(f64::NAN), NudgeStep::Down), 0.52));
        assert!(close(nudge_offset(Some(7.0), NudgeStep::Up), 0.98));
    }

    #[test]
    fn nudge_steps_use_the_wire_names_the_grip_sends() {
        for (wire, step) in [
            ("up", NudgeStep::Up),
            ("down", NudgeStep::Down),
            ("pageUp", NudgeStep::PageUp),
            ("pageDown", NudgeStep::PageDown),
            ("home", NudgeStep::Home),
            ("end", NudgeStep::End),
        ] {
            let parsed: NudgeStep = serde_json::from_value(serde_json::json!(wire)).unwrap();
            assert_eq!(parsed, step, "wire name {wire:?}");
        }
    }

    // ── rectangles ──────────────────────────────────────────────────────────

    #[test]
    fn rectangles_intersect_only_when_they_share_a_pixel() {
        let a = rect(0, 0, 100, 100);

        assert!(a.intersects(&rect(50, 50, 100, 100)));
        assert!(a.intersects(&rect(-50, -50, 100, 100)));
        assert!(a.intersects(&rect(10, 10, 5, 5)));
        assert!(
            !a.intersects(&rect(100, 0, 10, 10)),
            "touching is not overlap",
        );
        assert!(!a.intersects(&rect(0, 100, 10, 10)));
        assert!(!a.intersects(&rect(-10, 0, 10, 10)));
        assert!(!a.intersects(&rect(3000, 3000, 10, 10)));
    }

    #[test]
    fn a_notch_left_on_an_unplugged_monitor_does_not_intersect_the_work_area() {
        let gone = rect(2500, 300, 44, 204);
        assert!(!gone.intersects(&FHD));
    }

    #[test]
    fn contains_is_half_open_like_the_window_it_describes() {
        let r = rect(10, 10, 20, 20);

        assert!(r.contains(10.0, 10.0));
        assert!(r.contains(29.9, 29.9));
        assert!(!r.contains(30.0, 20.0));
        assert!(!r.contains(20.0, 9.9));
    }

    #[test]
    fn the_pointer_watch_polls_fast_only_near_the_right_edge() {
        assert!(near_right_edge(FHD, 1.0, 1842.0));
        assert!(near_right_edge(FHD, 1.0, 1919.0));
        assert!(!near_right_edge(FHD, 1.0, 1841.0));
        assert!(near_right_edge(FHD, 2.0, 1920.0 - 156.0));
        assert!(!near_right_edge(FHD, 2.0, 1920.0 - 157.0));
    }

    #[test]
    fn the_pointer_watch_polls_fast_near_the_edge_or_while_inside() {
        assert!(pointer_poll_fast(true, false));
        assert!(pointer_poll_fast(false, true));
        assert!(pointer_poll_fast(true, true));
        assert!(!pointer_poll_fast(false, false));
    }

    // ── wire format ─────────────────────────────────────────────────────────

    #[test]
    fn the_status_has_the_shape_the_ui_expects() {
        let status = NotchStatus {
            supported: true,
            enabled: true,
            active: false,
            reason: Some(NotchReason::NoMonitor),
            shape: NotchShape::Curved,
            offset: None,
            mode: NotchMode::Collapsed,
        };

        assert_eq!(
            serde_json::to_value(&status).unwrap(),
            serde_json::json!({
                "supported": true,
                "enabled": true,
                "active": false,
                "reason": "noMonitor",
                "shape": "curved",
                "offset": null,
                "mode": "collapsed",
            })
        );
    }

    #[test]
    fn every_reason_and_mode_uses_its_camel_case_wire_name() {
        let reasons = [
            (NotchReason::Disabled, "disabled"),
            (NotchReason::Wayland, "wayland"),
            (NotchReason::NoMonitor, "noMonitor"),
            (NotchReason::ShowFailed, "showFailed"),
            (NotchReason::Offscreen, "offscreen"),
        ];
        for (reason, wire) in reasons {
            assert_eq!(serde_json::to_value(reason).unwrap(), wire);
        }
        for (mode, wire) in [
            (NotchMode::Collapsed, "collapsed"),
            (NotchMode::Peek, "peek"),
            (NotchMode::Expanded, "expanded"),
        ] {
            assert_eq!(serde_json::to_value(mode).unwrap(), wire);
            let parsed: NotchMode = serde_json::from_value(serde_json::json!(wire)).unwrap();
            assert_eq!(parsed, mode);
        }
    }

    #[test]
    fn only_linux_gets_the_square_shell() {
        let expected = if cfg!(target_os = "linux") {
            NotchShape::Square
        } else {
            NotchShape::Curved
        };
        assert_eq!(shell_shape(), expected);
    }

    #[test]
    fn the_event_names_match_what_the_ui_listens_for() {
        assert_eq!(STATUS_EVENT, "notch://status");
        assert_eq!(POINTER_EVENT, "notch://pointer");
        assert_eq!(MENU_CLOSED_EVENT, "notch://menu-closed");
    }

    // ── the grip (M4) ───────────────────────────────────────────────────────

    #[test]
    fn the_grip_is_the_bottom_18_logical_px_of_the_window() {
        // A 44 x 204 window at (1876, 418): the grip is y in 604 .. 622.
        let window = rect(1876, 418, 44, 204);

        assert!(over_grip(window, 1.0, 1890.0, 621.0));
        assert!(over_grip(window, 1.0, 1890.0, 604.0));
        assert!(!over_grip(window, 1.0, 1890.0, 603.0));
        assert!(!over_grip(window, 1.0, 1890.0, 500.0));
    }

    #[test]
    fn the_grip_height_follows_the_display_scale() {
        // At 2x the grip is 36 physical px: y in 586 .. 622 of a 204 px window.
        let window = rect(0, 418, 88, 204);

        assert!(over_grip(window, 2.0, 10.0, 586.0));
        assert!(!over_grip(window, 2.0, 10.0, 585.0));
        // A bad scale reads as 1.
        assert!(over_grip(window, f64::NAN, 10.0, 604.0));
        assert!(!over_grip(window, f64::NAN, 10.0, 603.0));
    }

    #[test]
    fn a_pointer_outside_the_window_is_never_over_the_grip() {
        let window = rect(1876, 418, 44, 204);

        // Below the window, left of it, and exactly on its (excluded) bottom edge.
        assert!(!over_grip(window, 1.0, 1890.0, 700.0));
        assert!(!over_grip(window, 1.0, 1800.0, 615.0));
        assert!(!over_grip(window, 1.0, 1890.0, 622.0));
    }

    // The curved window has a 15.5 px shoulder under its shell (rounded to 16
    // physical px here), and the grip is the shell's last 18 px: for a
    // 44 x 204 window at (1876, 418), bottom 622, the grip is y in 588 .. 606
    // (curved) and 603 .. 621 (square).

    #[test]
    fn the_curved_grip_sits_above_the_bottom_shoulder() {
        let window = rect(1876, 418, 44, 204);
        let on = |y| over_drawn_grip(NotchShape::Curved, window, 1.0, 1890.0, y);

        // 22 px above the window bottom is on the grip, and used to read as off it.
        assert!(on(600.0));
        assert!(on(588.0));
        assert!(on(605.0));
        // The shoulder below the grip is not the grip (it used to be).
        assert!(!on(606.0));
        assert!(!on(615.0));
        assert!(!on(621.0));
        // Directly above the grip is the rings.
        assert!(!on(587.0));
        assert!(!on(500.0));
    }

    #[test]
    fn the_square_grip_is_the_row_above_the_one_pixel_border() {
        let window = rect(1876, 418, 44, 204);
        let on = |y| over_drawn_grip(NotchShape::Square, window, 1.0, 1890.0, y);

        assert!(on(603.0));
        assert!(on(620.0));
        assert!(!on(621.0));
        assert!(!on(602.0));
    }

    #[test]
    fn the_drawn_grip_follows_the_display_scale() {
        // At 2x the curved grip is 36 px tall and ends 31 px above the window
        // bottom (826): y in 759 .. 795.
        let window = rect(0, 418, 88, 408);
        let on = |y| over_drawn_grip(NotchShape::Curved, window, 2.0, 10.0, y);

        assert!(on(759.0));
        assert!(on(794.0));
        assert!(!on(795.0));
        assert!(!on(758.0));
        // A bad scale reads as 1.
        let small = rect(0, 418, 44, 204);
        assert!(over_drawn_grip(
            NotchShape::Curved,
            small,
            f64::NAN,
            10.0,
            600.0
        ));
    }

    #[test]
    fn a_pointer_outside_the_window_is_never_over_the_drawn_grip() {
        let window = rect(1876, 418, 44, 204);

        assert!(!over_drawn_grip(
            NotchShape::Curved,
            window,
            1.0,
            1800.0,
            600.0
        ));
        assert!(!over_drawn_grip(
            NotchShape::Curved,
            window,
            1.0,
            1890.0,
            700.0
        ));
    }

    #[test]
    fn the_shell_reading_marks_the_drawn_grip_and_leaves_the_rest_alone() {
        let window = rect(1876, 418, 44, 204);
        let read = |y| read_pointer_in_shell(NotchShape::Curved, window, FHD, 1.0, 1890.0, y);

        let reading = |over_grip| PointerReading {
            inside: true,
            over_grip,
            near_edge: true,
        };

        assert_eq!(read(600.0), reading(true));
        assert_eq!(read(615.0), reading(false));
        assert_eq!(read(450.0), reading(false));
    }

    #[test]
    fn the_fast_poll_distance_is_used_by_the_edge_check() {
        // 78 logical px: the edge of a 1920 px work area is 1842.
        assert!(near_right_edge(FHD, 1.0, 1842.0));
        assert!(!near_right_edge(FHD, 1.0, 1841.0));
        assert!(near_right_edge(FHD, 2.0, 1764.0));
        assert!(!near_right_edge(FHD, 2.0, 1763.0));
    }

    #[test]
    fn a_pointer_reading_says_inside_grip_and_near_edge_together() {
        let window = rect(1876, 418, 44, 204);

        let on_grip = read_pointer(window, FHD, 1.0, 1890.0, 615.0);
        let on_body = read_pointer(window, FHD, 1.0, 1890.0, 450.0);
        let near = read_pointer(window, FHD, 1.0, 1860.0, 10.0);
        let far = read_pointer(window, FHD, 1.0, 400.0, 10.0);

        let reading = |inside, over_grip, near_edge| PointerReading {
            inside,
            over_grip,
            near_edge,
        };
        assert_eq!(on_grip, reading(true, true, true));
        assert_eq!(on_body, reading(true, false, true));
        assert_eq!(near, reading(false, false, true));
        assert_eq!(far, PointerReading::default());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn the_pointer_payload_uses_the_wire_names_the_ui_reads() {
        let payload = PointerPayload {
            inside: true,
            over_grip: false,
            over_rings: true,
        };

        assert_eq!(
            serde_json::to_value(payload).unwrap(),
            serde_json::json!({ "inside": true, "overGrip": false, "overRings": true })
        );
    }

    // ── readiness (B1, C1) ──────────────────────────────────────────────────

    const SECOND: Duration = Duration::from_secs(1);

    #[test]
    fn a_ready_page_is_ready_however_long_it_waited() {
        assert_eq!(readiness_after(true, None), Readiness::Ready);
        assert_eq!(readiness_after(true, Some(SECOND * 60)), Readiness::Ready);
    }

    #[test]
    fn a_page_that_is_not_shown_is_not_waiting() {
        assert_eq!(readiness_after(false, None), Readiness::NotWaiting);
    }

    #[test]
    fn a_waiting_page_times_out_at_exactly_five_seconds() {
        assert_eq!(
            readiness_after(false, Some(Duration::ZERO)),
            Readiness::Pending(READY_DEADLINE)
        );
        assert_eq!(
            readiness_after(false, Some(Duration::from_millis(4_999))),
            Readiness::Pending(Duration::from_millis(1))
        );
        assert_eq!(
            readiness_after(false, Some(READY_DEADLINE)),
            Readiness::TimedOut,
        );
        assert_eq!(
            readiness_after(false, Some(SECOND * 30)),
            Readiness::TimedOut,
        );
    }

    #[test]
    fn the_deadline_is_five_seconds() {
        assert_eq!(READY_DEADLINE, Duration::from_secs(5));
    }

    #[test]
    fn only_a_timeout_counts_as_a_failed_check() {
        assert_eq!(readiness_check(Readiness::Ready), Ok(()));
        assert_eq!(readiness_check(Readiness::NotWaiting), Ok(()));
        assert_eq!(readiness_check(Readiness::Pending(SECOND)), Ok(()));
        assert_eq!(
            readiness_check(Readiness::TimedOut),
            Err(NotchReason::ShowFailed),
        );
    }

    #[test]
    fn the_notch_is_confirmed_only_when_on_screen_and_ready() {
        let readiness = [
            Readiness::Ready,
            Readiness::NotWaiting,
            Readiness::Pending(SECOND),
            Readiness::TimedOut,
        ];
        for on_screen in [false, true] {
            for r in readiness {
                assert_eq!(
                    is_confirmed(on_screen, r),
                    on_screen && r == Readiness::Ready,
                    "{on_screen} {r:?}"
                );
            }
        }
    }

    #[test]
    fn a_blank_notch_on_screen_is_not_confirmed_and_times_out_to_show_failed() {
        // The transparent window passes the visibility and rectangle checks (B1).
        let reason = |readiness| status_reason(true, Ok(()), Ok(()), true, true, readiness);

        assert_eq!(reason(Readiness::Ready), None);
        assert_eq!(reason(Readiness::Pending(SECOND)), None);
        assert_eq!(reason(Readiness::TimedOut), Some(NotchReason::ShowFailed));
        assert_eq!(reason(Readiness::NotWaiting), Some(NotchReason::ShowFailed));
    }

    #[test]
    fn the_status_reason_names_the_first_thing_that_is_wrong() {
        let ready = Readiness::Ready;

        assert_eq!(
            status_reason(false, Ok(()), Ok(()), true, true, ready),
            Some(NotchReason::Disabled)
        );
        assert_eq!(
            status_reason(true, Err(NotchReason::Wayland), Ok(()), true, true, ready),
            Some(NotchReason::Wayland)
        );
        assert_eq!(
            status_reason(true, Ok(()), Err(NotchReason::NoMonitor), true, true, ready),
            Some(NotchReason::NoMonitor)
        );
        assert_eq!(
            status_reason(true, Ok(()), Ok(()), false, false, ready),
            Some(NotchReason::ShowFailed)
        );
        assert_eq!(
            status_reason(true, Ok(()), Ok(()), true, false, ready),
            Some(NotchReason::Offscreen)
        );
        assert_eq!(status_reason(true, Ok(()), Ok(()), true, true, ready), None);
    }

    // ── the grip of a short notch (R4) ──────────────────────────────────────

    /// The grip plus one 38 px row: a short notch, as with the first
    /// run's "+" alone. The window is as tall as the content's 120 px floor
    /// used to make it, or has not shrunk to a shorter notch yet.
    const ONE_ROW: f64 = 56.0;

    #[test]
    fn the_content_rect_is_the_window_cut_to_the_content() {
        let window = rect(1856, 100, 64, 120);

        assert_eq!(content_rect(window, ONE_ROW, 1.0), rect(1856, 100, 64, 56));
        assert_eq!(content_rect(window, ONE_ROW, 2.0), rect(1856, 100, 64, 112));
        assert_eq!(content_rect(window, 120.0, 1.0), window, "an exact fit");
    }

    #[test]
    fn the_content_rect_never_grows_the_window_and_survives_a_bad_height() {
        let window = rect(1856, 100, 64, 120);

        assert_eq!(content_rect(window, 600.0, 1.0), window);
        assert_eq!(content_rect(window, f64::NAN, 1.0).h, 120);
        assert_eq!(content_rect(window, -5.0, 1.0).h, 120);
        assert_eq!(content_rect(window, ONE_ROW, f64::NAN).h, 56);
        assert_eq!(content_rect(rect(0, 0, 64, 300), f64::NAN, 1.0).h, 181);
    }

    /// What the pointer at `y` reads, over a window `window_h` physical px
    /// tall whose content is `content_h` logical px tall, at `scale`.
    fn grip_reading(
        shape: NotchShape,
        window_h: u32,
        content_h: f64,
        scale: f64,
        y: f64,
    ) -> PointerReading {
        let window = rect(1856, 100, 64, window_h);
        read_pointer_over_content(shape, window, content_h, FHD, scale, 1890.0, y)
    }

    #[test]
    fn the_grip_of_a_one_ring_notch_is_where_it_is_drawn_not_at_the_window_bottom() {
        // 1x, curved: the shell ends 16 px above the content's bottom (156), so
        // the grip is y 122 to 140. The 120 px window's bottom is 220.
        let at = |y| grip_reading(NotchShape::Curved, 120, ONE_ROW, 1.0, y);
        assert!(at(130.0).over_grip, "on the drawn grip");
        assert!(!at(121.0).over_grip, "above it");
        assert!(!at(150.0).over_grip, "on the shoulder, below the grip");
        assert!(!at(195.0).over_grip, "where the window's own bottom put it");
        assert!(!at(195.0).inside, "and that is no part of the notch");

        // 2x: everything doubles.
        let at = |y| grip_reading(NotchShape::Curved, 240, ONE_ROW, 2.0, y);
        assert!(at(160.0).over_grip);
        assert!(!at(144.0).over_grip);
        assert!(!at(185.0).over_grip);
        assert!(!at(410.0).over_grip);
    }

    #[test]
    fn the_grip_of_the_first_run_plus_notch_is_where_it_is_drawn_at_1x_and_2x() {
        // The same height, in the square shell: the border is 1 px, the grip
        // is y 137 to 155 at 1x (content bottom 156), 174 to 210 at 2x (212).
        let at = |y| grip_reading(NotchShape::Square, 120, ONE_ROW, 1.0, y);
        assert!(at(145.0).over_grip);
        assert!(!at(136.0).over_grip);
        assert!(!at(155.0).over_grip);
        assert!(!at(210.0).over_grip);

        let at = |y| grip_reading(NotchShape::Square, 240, ONE_ROW, 2.0, y);
        assert!(at(190.0).over_grip);
        assert!(!at(172.0).over_grip);
        assert!(!at(210.0).over_grip);
        assert!(!at(300.0).over_grip);
    }

    #[test]
    fn a_notch_as_tall_as_its_window_reads_the_pointer_as_before() {
        let window = rect(1856, 100, 64, 204);
        for y in [100.0, 150.0, 250.0, 279.0, 288.0, 300.0] {
            let old = read_pointer_in_shell(NotchShape::Curved, window, FHD, 1.0, 1890.0, y);
            let new =
                read_pointer_over_content(NotchShape::Curved, window, 204.0, FHD, 1.0, 1890.0, y);
            assert_eq!(new, old, "at y {y}");
        }
    }

    // ── the menu's request id (R5) ──────────────────────────────────────────

    #[test]
    fn a_menu_request_carries_its_id_in_one_header() {
        assert_eq!(MENU_REQUEST_HEADER, "x-notch-menu-request");
        assert_eq!(menu_request_id(Some("7")), Some(7));
        assert_eq!(menu_request_id(Some(" 12 ")), Some(12));
        assert_eq!(menu_request_id(Some("0")), Some(0));
    }

    #[test]
    fn a_request_with_no_usable_id_has_none() {
        assert_eq!(menu_request_id(None), None);
        for header in ["", "x", "-1", "1.5", "99999999999999999999999"] {
            assert_eq!(menu_request_id(Some(header)), None, "header {header:?}");
        }
    }

    #[test]
    fn the_menu_closed_payload_of_an_untagged_request_is_what_it_always_was() {
        // `()` was the payload before ids: JSON null. An untagged request must
        // still send exactly that, and a tagged one a plain number.
        let before = serde_json::to_value(()).unwrap();
        let untagged = serde_json::to_value(menu_request_id(None)).unwrap();
        let tagged = serde_json::to_value(menu_request_id(Some("3"))).unwrap();

        assert_eq!(untagged, before);
        assert_eq!(tagged, serde_json::json!(3));
    }

    #[test]
    fn a_page_is_ready_after_it_says_so_and_not_ready_again_after_a_reload() {
        let now = Instant::now();
        let mut state = NotchState::new();

        assert_eq!(state.readiness(now), Readiness::NotWaiting);
        state.shown(now);
        assert_eq!(state.readiness(now), Readiness::Pending(READY_DEADLINE));
        state.page_ready();
        assert_eq!(state.readiness(now), Readiness::Ready);
        state.page_started(false, now);
        assert_eq!(state.readiness(now), Readiness::NotWaiting);
        state.shown(now);
        assert_eq!(state.readiness(now + READY_DEADLINE), Readiness::TimedOut);
    }

    #[test]
    fn a_reload_of_a_visible_notch_starts_the_wait_at_once() {
        let now = Instant::now();
        let mut state = NotchState::new();
        state.page_ready();

        state.page_started(true, now);

        assert_eq!(state.readiness(now), Readiness::Pending(READY_DEADLINE));
        assert_eq!(state.readiness(now + READY_DEADLINE), Readiness::TimedOut);
    }

    #[test]
    fn showing_again_does_not_restart_the_wait() {
        let start = Instant::now();
        let mut state = NotchState::new();

        state.shown(start);
        state.shown(start + SECOND * 4);

        assert_eq!(
            state.readiness(start + SECOND * 4),
            Readiness::Pending(SECOND)
        );
    }

    #[test]
    fn showing_a_ready_page_never_starts_a_wait() {
        let now = Instant::now();
        let mut state = NotchState::new();
        state.page_ready();

        state.shown(now);

        assert_eq!(state.waiting_since, None);
        assert_eq!(state.readiness(now + SECOND * 60), Readiness::Ready);
    }

    #[test]
    fn hiding_stops_the_wait_but_keeps_a_ready_page_ready() {
        let now = Instant::now();
        let mut waiting = NotchState::new();
        waiting.shown(now);
        let mut ready = NotchState::new();
        ready.page_ready();

        waiting.hidden();
        ready.hidden();

        assert_eq!(waiting.readiness(now + SECOND * 60), Readiness::NotWaiting);
        assert_eq!(ready.readiness(now), Readiness::Ready);
    }

    // ── the heartbeat (C1b) ─────────────────────────────────────────────────

    #[test]
    fn the_beat_timing_leaves_room_for_throttled_timers() {
        // Nine beats fit in the timeout, and the first-show deadline is untouched.
        assert!(HB_TIMEOUT >= HB_INTERVAL * 3);
        assert_eq!(HB_TIMEOUT, Duration::from_secs(90));
        assert_eq!(READY_DEADLINE, Duration::from_secs(5));
    }

    #[test]
    fn a_page_that_keeps_beating_stays_ready_for_ever() {
        let start = Instant::now();
        let mut state = NotchState::new();
        state.shown(start);
        state.beat(start);

        for n in 1..=100u32 {
            let now = start + HB_INTERVAL * n;
            assert_eq!(state.readiness(now), Readiness::Ready, "before beat {n}");
            state.beat(now);
        }
    }

    #[test]
    fn a_stale_beat_times_out_so_the_tray_comes_back_and_the_status_is_show_failed() {
        let start = Instant::now();
        let mut state = NotchState::new();
        state.shown(start);
        state.beat(start);

        let late = start + HB_TIMEOUT;
        assert_eq!(state.readiness(late - SECOND), Readiness::Ready);
        let readiness = state.readiness(late);
        assert_eq!(readiness, Readiness::TimedOut);

        // Not confirmed: the tray stays visible. And the status says why.
        assert!(!is_confirmed(true, readiness));
        assert_eq!(
            status_reason(true, Ok(()), Ok(()), true, true, readiness),
            Some(NotchReason::ShowFailed)
        );
        assert_eq!(readiness_check(readiness), Err(NotchReason::ShowFailed));
    }

    #[test]
    fn a_late_beat_recovers_a_lapsed_notch() {
        let start = Instant::now();
        let mut state = NotchState::new();
        state.shown(start);
        state.beat(start);
        let late = start + HB_TIMEOUT + SECOND;
        // The deadline task gave up on it and hid it.
        state.lapsed();
        state.hidden();

        // The page's next beat counts as a first one and asks for an update.
        assert!(state.beat(late));
        // The update shows the notch again, and it is ready.
        state.shown(late);
        assert_eq!(state.readiness(late), Readiness::Ready);
    }

    #[test]
    fn a_late_beat_also_recovers_a_notch_that_was_stale_but_not_yet_given_up_on() {
        let start = Instant::now();
        let mut state = NotchState::new();
        state.shown(start);
        state.beat(start);
        let late = start + HB_TIMEOUT + SECOND;
        assert_eq!(state.readiness(late), Readiness::TimedOut);

        assert!(state.beat(late));
        assert_eq!(state.readiness(late), Readiness::Ready);
    }

    #[test]
    fn a_beat_of_a_healthy_notch_asks_for_no_update() {
        let start = Instant::now();
        let mut state = NotchState::new();
        state.shown(start);

        assert!(state.beat(start), "the first call is a change");
        assert!(!state.beat(start + HB_INTERVAL), "a repeat is not");
        assert!(!state.beat(start + HB_INTERVAL * 2));
    }

    #[test]
    fn a_hidden_notch_never_goes_stale_and_its_beats_ask_for_no_update() {
        let start = Instant::now();
        let mut state = NotchState::new();
        state.shown(start);
        state.beat(start);
        state.hidden();

        assert_eq!(state.readiness(start + HB_TIMEOUT * 10), Readiness::Ready);
        assert_eq!(state.beat_left(start + HB_TIMEOUT * 10), None);
        assert!(!state.beat(start + HB_TIMEOUT * 10));
    }

    #[test]
    fn showing_again_after_a_long_hide_needs_a_new_beat_before_the_tray_may_go() {
        let start = Instant::now();
        let mut state = NotchState::new();
        state.shown(start);
        state.beat(start);
        state.hidden();

        // Hidden for ten minutes, its timers throttled or suspended or dead.
        let back = start + SECOND * 600;
        state.shown(back);

        // A show is not a sign of life: not Ready, so the tray stays visible.
        let readiness = state.readiness(back);
        assert_eq!(readiness, Readiness::Pending(READY_DEADLINE));
        assert!(!is_confirmed(true, readiness));
        assert_eq!(
            state.readiness(back + SECOND * 4),
            Readiness::Pending(SECOND),
            "the five seconds of a first show, counted from this show"
        );
    }

    #[test]
    fn a_fresh_beat_after_a_long_hide_confirms_the_notch() {
        let start = Instant::now();
        let mut state = NotchState::new();
        state.shown(start);
        state.beat(start);
        state.hidden();
        let back = start + SECOND * 600;
        state.shown(back);

        // The page answers the show: that is a change, and it confirms.
        assert!(state.beat(back + SECOND * 2));

        assert_eq!(state.readiness(back + SECOND * 2), Readiness::Ready);
        assert!(is_confirmed(true, state.readiness(back + SECOND * 3)));
    }

    #[test]
    fn a_long_hidden_page_that_stays_silent_times_out_five_seconds_after_the_show() {
        let start = Instant::now();
        let mut state = NotchState::new();
        state.shown(start);
        state.beat(start);
        state.hidden();
        let back = start + SECOND * 600;
        state.shown(back);

        let readiness = state.readiness(back + READY_DEADLINE);

        assert_eq!(readiness, Readiness::TimedOut);
        assert_eq!(readiness_check(readiness), Err(NotchReason::ShowFailed));
        assert!(!is_confirmed(true, readiness));
    }

    #[test]
    fn a_recent_beat_before_a_hide_still_counts_after_the_show() {
        let start = Instant::now();
        let mut state = NotchState::new();
        state.shown(start);
        state.beat(start);
        state.hidden();

        // Hidden for 30 s: the last beat is 30 s old, which is real evidence.
        let back = start + SECOND * 30;
        state.shown(back);

        assert_eq!(state.readiness(back), Readiness::Ready);
        // And it ages like any beat: 90 s after it, it is gone. The window was
        // up when it ran out, so the five seconds do not start over.
        assert_eq!(state.readiness(start + HB_TIMEOUT), Readiness::TimedOut);
    }

    #[test]
    fn a_reload_while_the_notch_is_shown_gives_it_five_seconds_whatever_it_had_left() {
        let start = Instant::now();
        let mut state = NotchState::new();
        state.shown(start);
        state.beat(start);
        // A deadline task is asleep for another 80 s when the page reloads.
        let reload = start + SECOND * 10;
        assert_eq!(state.beat_left(reload), Some(HB_TIMEOUT - SECOND * 10));

        state.page_started(true, reload);

        assert_eq!(state.readiness(reload), Readiness::Pending(READY_DEADLINE));
        assert_eq!(
            state.readiness(reload + READY_DEADLINE),
            Readiness::TimedOut,
        );
        assert_eq!(
            state.beat_left(reload),
            None,
            "nothing is waiting for a beat any more",
        );
    }

    #[test]
    fn a_reload_of_a_hidden_notch_starts_no_wait() {
        let start = Instant::now();
        let mut state = NotchState::new();
        state.shown(start);
        state.beat(start);
        state.hidden();

        state.page_started(false, start + SECOND);

        assert_eq!(state.readiness(start + SECOND * 100), Readiness::NotWaiting);
        // Shown later, it has five seconds from the show.
        state.shown(start + SECOND * 100);
        assert_eq!(
            state.readiness(start + SECOND * 100),
            Readiness::Pending(READY_DEADLINE),
        );
    }

    #[test]
    fn showing_a_visible_notch_again_does_not_refresh_the_beat() {
        // The watchdog calls show every 30 s; that must not hide a dead page.
        let start = Instant::now();
        let mut state = NotchState::new();
        state.shown(start);
        state.beat(start);

        for n in 1..=3u32 {
            state.shown(start + SECOND * 30 * n);
        }

        assert_eq!(state.readiness(start + HB_TIMEOUT), Readiness::TimedOut);
    }

    #[test]
    fn the_beat_deadline_moves_with_each_beat() {
        let start = Instant::now();
        let mut state = NotchState::new();
        state.shown(start);
        state.beat(start);

        assert_eq!(state.beat_left(start), Some(HB_TIMEOUT));
        assert_eq!(
            state.beat_left(start + SECOND * 30),
            Some(HB_TIMEOUT - SECOND * 30),
        );
        state.beat(start + SECOND * 30);
        assert_eq!(state.beat_left(start + SECOND * 30), Some(HB_TIMEOUT));
        assert_eq!(
            state.beat_left(start + HB_TIMEOUT * 5),
            Some(Duration::ZERO),
        );
    }

    #[test]
    fn a_page_that_never_says_ready_still_times_out_after_five_seconds() {
        let start = Instant::now();
        let mut state = NotchState::new();
        state.shown(start);

        assert_eq!(
            state.readiness(start + READY_DEADLINE - SECOND),
            Readiness::Pending(SECOND),
        );
        assert_eq!(state.readiness(start + READY_DEADLINE), Readiness::TimedOut);
        assert_eq!(state.beat_left(start), None);
    }

    #[test]
    fn a_reload_while_the_grip_is_held_ends_the_native_drag() {
        let now = Instant::now();
        let mut state = NotchState::new();
        state.grab = Some(10.0);
        assert!(state.park_mode_request(NotchMode::Expanded, 300.0));

        state.page_started(true, now);

        assert_eq!(state.grab, None, "no grab survives the old page");
        assert_eq!(state.parked, None, "and nothing stays parked for it");
        assert!(
            !state.park_mode_request(NotchMode::Collapsed, 200.0),
            "the new page's first resize is applied, not parked"
        );
    }

    #[test]
    fn a_reload_of_a_hidden_notch_ends_a_held_drag_too() {
        let mut state = NotchState::new();
        state.grab = Some(10.0);

        state.page_started(false, Instant::now());

        assert_eq!(state.grab, None);
    }

    #[test]
    fn a_reload_clears_the_beat_at_once() {
        let start = Instant::now();
        let mut state = NotchState::new();
        state.shown(start);
        state.beat(start);

        state.page_started(true, start + SECOND);

        assert_eq!(
            state.readiness(start + SECOND),
            Readiness::Pending(READY_DEADLINE),
        );
        assert_eq!(state.beat_left(start + SECOND), None);
    }

    // ── the page-load re-check (P) ──────────────────────────────────────────

    #[test]
    fn the_reset_is_in_place_before_a_posted_recheck_can_read_it() {
        // The re-check is posted after the callback; it reads the state then.
        // So all it can see is the reset: not ready, not confirmed.
        let now = Instant::now();
        let mut state = NotchState::new();
        state.shown(now);
        state.beat(now);
        assert!(is_confirmed(true, state.readiness(now)));

        state.page_started(true, now);

        assert!(!is_confirmed(true, state.readiness(now)));
        assert_eq!(
            status_reason(true, Ok(()), Ok(()), true, true, state.readiness(now)),
            None,
            "starting up is not a failure"
        );
    }

    // ── showing without taking focus (B3) ───────────────────────────────────

    #[test]
    fn a_visible_notch_is_not_shown_again() {
        for mode in [NotchMode::Collapsed, NotchMode::Peek, NotchMode::Expanded] {
            assert!(!show_plan(true, mode).show, "{mode:?}");
        }
    }

    #[test]
    fn a_hidden_notch_is_shown_and_never_focusable_while_it_is() {
        for mode in [NotchMode::Collapsed, NotchMode::Peek, NotchMode::Expanded] {
            let plan = show_plan(false, mode);

            assert!(plan.show, "{mode:?}");
            assert!(!plan.focusable_during_show, "{mode:?}");
        }
    }

    #[test]
    fn only_an_expanded_notch_is_focusable_afterwards() {
        for visible in [false, true] {
            assert!(show_plan(visible, NotchMode::Expanded).focusable_after);
            assert!(!show_plan(visible, NotchMode::Peek).focusable_after);
            assert!(!show_plan(visible, NotchMode::Collapsed).focusable_after);
        }
    }

    // ── a resize during a drag (M2) ─────────────────────────────────────────

    #[test]
    fn a_resize_outside_a_drag_is_not_kept() {
        let mut state = NotchState::new();

        assert!(!state.park_mode_request(NotchMode::Expanded, 300.0));
        assert_eq!(state.parked, None);
    }

    #[test]
    fn a_resize_during_a_drag_is_kept_and_the_last_one_wins() {
        let mut state = NotchState::new();
        state.grab = Some(10.0);

        assert!(state.park_mode_request(NotchMode::Peek, 250.0));
        assert!(state.park_mode_request(NotchMode::Expanded, 300.0));

        assert_eq!(state.take_parked(), None, "not while the drag goes on");
        assert_eq!(
            state.mode,
            NotchMode::Collapsed,
            "the window did not change",
        );
        state.grab = None;
        assert_eq!(state.take_parked(), Some((NotchMode::Expanded, 300.0)));
        assert_eq!(state.take_parked(), None, "taken once");
    }

    #[test]
    fn a_kept_resize_is_applied_with_its_height() {
        let mut state = NotchState::new();

        state.apply_mode(NotchMode::Expanded, 300.0);
        assert_eq!((state.mode, state.content_h), (NotchMode::Expanded, 300.0));

        // A height that is not a real one keeps the last good one.
        state.apply_mode(NotchMode::Collapsed, 0.0);
        assert_eq!((state.mode, state.content_h), (NotchMode::Collapsed, 300.0));
        state.apply_mode(NotchMode::Collapsed, f64::NAN);
        assert_eq!(state.content_h, 300.0);
    }

    #[test]
    fn hiding_ends_a_drag_but_keeps_the_resize_asked_for() {
        let mut state = NotchState::new();
        state.grab = Some(10.0);
        state.park_mode_request(NotchMode::Peek, 250.0);

        state.hidden();

        assert_eq!(state.grab, None);
        assert_eq!(state.take_parked(), Some((NotchMode::Peek, 250.0)));
    }

    // ── the cap on a short work area (M3) ───────────────────────────────────

    #[test]
    fn the_window_never_grows_past_the_work_area_less_both_margins() {
        // 600 px work area: at most 600 - 16 = 584, however tall the content.
        let short = rect(0, 0, 1920, 600);

        let r = notch_rect(short, 1.0, NotchMode::Collapsed, 900.0, None);

        assert_eq!(r.h, 584);
        assert_eq!(r.y, 8);
    }
}
