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

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewWindow};

use crate::{
    commands::{AppState, IpcError},
    settings::SETTINGS_UPDATED_EVENT,
};

/// Label of the notch window in `tauri.conf.json`.
pub const NOTCH_LABEL: &str = "notch";
/// Emitted to every window, with a [`NotchStatus`], whenever the status changes.
pub const STATUS_EVENT: &str = "notch://status";
/// Emitted to the notch window on macOS only, with `{ inside: bool }`: the
/// pointer entered or left it. A window of an inactive app gets no hover
/// events there, so Rust watches the cursor instead (R14).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub const POINTER_EVENT: &str = "notch://pointer";

/// Emitted to every window, with no payload, once the notch's native menu has
/// gone away (an item was chosen or it was dismissed). The notch UI uses it to
/// leave the state it held while the menu was open.
pub const MENU_CLOSED_EVENT: &str = "notch://menu-closed";

/// Logical widths of the three sizes. The height is whatever the content needs.
const WIDTH_COLLAPSED: f64 = 44.0;
const WIDTH_PEEK: f64 = 248.0;
const WIDTH_EXPANDED: f64 = 364.0;
/// Logical px kept clear above and below the notch, so it never touches a
/// screen corner or sits under the taskbar's rounded edge.
const EDGE_MARGIN: f64 = 8.0;
/// 14 px grip + 5 slots of 38 px: the collapsed height before the UI reports
/// its own.
const DEFAULT_CONTENT_HEIGHT: f64 = 204.0;

/// Logical px from the right edge within which the macOS pointer watch polls
/// at its fast rate.
#[cfg(target_os = "macos")]
const POINTER_NEAR_EDGE: f64 = 64.0;
#[cfg(target_os = "macos")]
const POINTER_POLL_NEAR: std::time::Duration = std::time::Duration::from_millis(100);
#[cfg(target_os = "macos")]
const POINTER_POLL_IDLE: std::time::Duration = std::time::Duration::from_millis(500);

// ── Types shared with the UI ────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum NotchMode {
    /// 44 px: one ring per account and the grip.
    Collapsed,
    /// 248 px: hover or auto-peek, read-only.
    Peek,
    /// 364 px: the popover's content.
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

#[cfg(target_os = "macos")]
#[derive(Debug, Clone, Serialize)]
struct PointerPayload {
    inside: bool,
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

/// Whether a cursor at physical `x` is within 64 logical px of the right edge
/// of `work`: the only place the macOS pointer watch needs to poll quickly.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn near_right_edge(work: PhysicalRect, scale: f64, x: f64) -> bool {
    x >= work.right() as f64 - 64.0 * sane_scale(scale)
}

/// The macOS pointer watch reports in these modes. Not while expanded: a
/// focused window gets its hover events itself.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn pointer_watch_applies(mode: NotchMode) -> bool {
    matches!(mode, NotchMode::Collapsed | NotchMode::Peek)
}

/// Poll quickly near the edge, and while the pointer is inside so that
/// leaving is noticed at once.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn pointer_poll_fast(near_edge: bool, inside: bool) -> bool {
    near_edge || inside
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
}

static STATE: Mutex<NotchState> = Mutex::new(NotchState {
    mode: NotchMode::Collapsed,
    content_h: DEFAULT_CONTENT_HEIGHT,
    offset: None,
    dirty: false,
    grab: None,
});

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
        let rect = notch_rect(work, scale, state.mode, state.content_h, state.offset);
        (state.mode, rect)
    };
    place(&window, rect)?;
    apply_focusable(&window, mode);
    window.show().map_err(|error| {
        log::warn!("notch: could not show the window: {error}");
        NotchReason::ShowFailed
    })?;
    #[cfg(target_os = "macos")]
    start_pointer_watch(app);
    Ok(())
}

/// Hide the notch. The window and its page stay alive.
pub fn hide(app: &AppHandle) {
    lock_state().grab = None;
    if let Some(window) = window(app) {
        if let Err(error) = window.hide() {
            log::warn!("notch: could not hide the window: {error}");
        }
    }
}

/// The notch is visible **and** overlaps the primary monitor's work area. The
/// tray icon may only go away once this is true.
pub fn confirmed_visible(app: &AppHandle) -> bool {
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
    if confirmed_visible(app) {
        return Ok(());
    }
    clear_saved_offset(app);
    show_and_place(app)?;
    if confirmed_visible(app) {
        Ok(())
    } else {
        Err(NotchReason::Offscreen)
    }
}

pub fn status(app: &AppHandle) -> NotchStatus {
    let enabled = notch_enabled(app);
    let supported = supported();
    let (mode, offset) = {
        let mut state = lock_state();
        sync_offset(app, &mut state);
        (state.mode, state.offset)
    };
    let confirmed = confirmed_visible(app);
    let active = enabled && supported.is_ok() && confirmed;
    let reason = if !enabled {
        Some(NotchReason::Disabled)
    } else if let Err(reason) = supported {
        Some(reason)
    } else if confirmed {
        None
    } else {
        Some(not_on_screen_reason(app))
    };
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

/// Tell the UI the native menu is gone.
pub fn emit_menu_closed(app: &AppHandle) {
    if let Err(error) = app.emit(MENU_CLOSED_EVENT, ()) {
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

/// Why an enabled, supported notch is not confirmed on screen.
fn not_on_screen_reason(app: &AppHandle) -> NotchReason {
    if let Err(reason) = primary_work_area(app) {
        return reason;
    }
    let visible = window(app).is_some_and(|window| window.is_visible().unwrap_or(false));
    if visible {
        NotchReason::Offscreen
    } else {
        NotchReason::ShowFailed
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
    if app_state.settings.snapshot().settings.notch_offset.is_none() {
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
        state.mode = mode;
        if content_height.is_finite() && content_height >= 1.0 {
            state.content_h = content_height;
        }
        notch_rect(work, scale, state.mode, state.content_h, state.offset)
    };
    place(&window, rect).map_err(|reason| internal(format!("could not resize ({reason:?})")))?;
    apply_focusable(&window, mode);
    Ok(())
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
    commit_offset(&app, &app_state)?;
    let current = status(&app);
    emit(&app, &current);
    Ok(current)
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
/// Polls only while the notch is collapsed or peeking (a peek opened by this
/// fallback must also see the pointer leave) and not at all while expanded. It
/// polls at 10 Hz when the cursor is within 64 logical px of the right edge or
/// inside the notch, and at 2 Hz otherwise, so an idle notch costs next to
/// nothing (P-4).
#[cfg(target_os = "macos")]
fn start_pointer_watch(app: &AppHandle) {
    if POINTER_WATCH_RUNNING.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut inside = false;
        while let Some(delay) = pointer_tick(&app, &mut inside) {
            tokio::time::sleep(delay).await;
        }
        POINTER_WATCH_RUNNING.store(false, Ordering::SeqCst);
    });
}

/// One poll. Returns how long to wait before the next, or `None` once the
/// notch is hidden or gone.
#[cfg(target_os = "macos")]
fn pointer_tick(app: &AppHandle, inside: &mut bool) -> Option<std::time::Duration> {
    let window = window(app)?;
    if !window.is_visible().unwrap_or(false) {
        return None;
    }
    if !pointer_watch_applies(lock_state().mode) {
        *inside = false;
        return Some(POINTER_POLL_IDLE);
    }
    let (Ok(cursor), Some(rect), Ok((work, scale))) = (
        app.cursor_position(),
        window_rect(&window),
        primary_work_area(app),
    ) else {
        return Some(POINTER_POLL_IDLE);
    };
    let now_inside = rect.contains(cursor.x, cursor.y);
    if now_inside != *inside {
        *inside = now_inside;
        let payload = PointerPayload { inside: now_inside };
        if let Err(error) = app.emit_to(NOTCH_LABEL, POINTER_EVENT, payload) {
            log::warn!("notch: could not emit the pointer event: {error}");
        }
    }
    Some(if pointer_poll_fast(near_right_edge(work, scale, cursor.x), now_inside) {
        POINTER_POLL_NEAR
    } else {
        POINTER_POLL_IDLE
    })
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

        assert_eq!(collapsed, rect(1876, 418, 44, 204));
        assert_eq!(peek, rect(1672, 418, 248, 204));
        assert_eq!(expanded, rect(1556, 418, 364, 204));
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
        let s15 = notch_rect(rect(0, 0, 2880, 1560), 1.5, NotchMode::Collapsed, 204.0, None);
        let s20 = notch_rect(rect(0, 0, 3840, 2100), 2.0, NotchMode::Collapsed, 204.0, None);
        let s20_top = notch_rect(
            rect(0, 0, 3840, 2100),
            2.0,
            NotchMode::Collapsed,
            204.0,
            Some(0.0),
        );

        // 44 x 204 logical, 12 px margin at 1.5, 16 px at 2.0.
        assert_eq!(s15, rect(2814, 627, 66, 306));
        assert_eq!(s20, rect(3752, 846, 88, 408));
        assert_eq!(s20_top.y, 16);
    }

    #[test]
    fn a_monitor_left_of_the_origin_keeps_its_negative_coordinates() {
        let work = rect(-1920, 0, 1920, 1040);
        let r = notch_rect(work, 1.0, NotchMode::Collapsed, 204.0, Some(0.0));

        assert_eq!(r, rect(-44, 8, 44, 204));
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

        assert_eq!(r.x, 1816);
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

        assert_eq!(nan_h.h, 204);
        assert_eq!(zero_h.h, 1);
        assert_eq!(bad_scale, rect(1876, 418, 44, 204));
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
        assert!(!a.intersects(&rect(100, 0, 10, 10)), "touching is not overlap");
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
        assert!(near_right_edge(FHD, 1.0, 1856.0));
        assert!(near_right_edge(FHD, 1.0, 1919.0));
        assert!(!near_right_edge(FHD, 1.0, 1855.0));
        assert!(near_right_edge(FHD, 2.0, 1920.0 - 128.0));
        assert!(!near_right_edge(FHD, 2.0, 1920.0 - 129.0));
    }

    #[test]
    fn the_pointer_watch_runs_while_collapsed_or_peeking_but_not_expanded() {
        assert!(pointer_watch_applies(NotchMode::Collapsed));
        assert!(pointer_watch_applies(NotchMode::Peek));
        assert!(!pointer_watch_applies(NotchMode::Expanded));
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
}
