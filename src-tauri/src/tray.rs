//! The icon near the clock: the widget's rings, small.
//!
//! The 5-hour limit is the outer ring and the week the inner one, filled with
//! what the user chose to see (left or used). An account with one limit gets
//! one ring. The exact number is in the hover text (`poller::tray_tooltip`).
//!
//! Colour encodes state and nothing else (PRODUCT.md): a healthy ring is a
//! near-neutral ink. macOS keeps only the alpha channel, so a low account also
//! gets a dot in the middle, small then large (see [`State::dot`]).
//!
//! The icon sits on the OS taskbar, not in the app window, so its ink follows
//! the taskbar's theme ([`AmbientTheme`]) and never the app's own setting.

use std::hash::{DefaultHasher, Hash, Hasher};
use std::sync::atomic::{AtomicBool, Ordering};

use tiny_skia::{
    Color, FillRule, LineCap, Paint, PathBuilder, Pixmap, Stroke, StrokeDash, Transform,
};

/// The "What's left / What's used" setting, kept in step by `SettingsStore`.
static SHOW_LEFT: AtomicBool = AtomicBool::new(false);

pub fn set_show_left(on: bool) {
    SHOW_LEFT.store(on, Ordering::Relaxed);
}

/// The background the tray icon is actually composited against: the OS
/// taskbar (Windows/Linux) or menu bar (macOS). Deliberately independent of
/// this app's own day/night preference — see the module docs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AmbientTheme {
    Light,
    Dark,
}

impl AmbientTheme {
    /// Detect the OS's tray/taskbar background. Never used from tests —
    /// tests inject an [`AmbientTheme`] directly so the colour and
    /// cache-key logic can be exercised without touching the registry.
    #[cfg(windows)]
    pub fn detect() -> Self {
        detect_windows().unwrap_or(AmbientTheme::Dark)
    }

    #[cfg(target_os = "macos")]
    pub fn detect() -> Self {
        // Tray icons are template images on macOS (`icon_as_template(true)`,
        // set in `lib.rs`), so AppKit itself recolours the bitmap for the
        // current menu-bar appearance after the fact — this module's
        // light/dark ink branch never actually runs there. The constant only
        // needs to be *a* valid value so the shared rendering path and cache
        // key stay well-defined.
        AmbientTheme::Dark
    }

    #[cfg(not(any(windows, target_os = "macos")))]
    pub fn detect() -> Self {
        // No reliable cross-desktop-environment signal on Linux: GNOME, KDE,
        // XFCE and friends each expose (or don't expose) panel theme
        // differently, and none of it is queryable from a background
        // process without a desktop-specific dependency. Default to dark,
        // matching both the common case for Linux panels and this app's
        // existing default everywhere else absent better information.
        AmbientTheme::Dark
    }
}

/// Read `HKCU\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize`,
/// `SystemUsesLightTheme` (DWORD; 1 = light taskbar, 0 = dark).
///
/// This shells out to `reg query` rather than calling the Win32 registry API
/// directly: the native route needs `windows-sys`'s `Win32_System_Registry`
/// feature, which isn't enabled on the dependency in `Cargo.toml` (out of
/// scope for this change — see the accompanying report). `reg query` is the
/// documented fallback and only runs when a caller asks for the current
/// theme, not per pixel.
#[cfg(windows)]
fn detect_windows() -> Option<AmbientTheme> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    /// Without this, `reg.exe` — a console program spawned from a GUI process —
    /// gets its own console window. The tray repaint re-probes the theme every
    /// minute, so the result was a terminal flashing open and shut on the
    /// user's desktop roughly once a minute. `wsl.rs` guards its spawns the
    /// same way, for the same reason.
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let output = Command::new("reg")
        .args([
            "query",
            r"HKCU\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize",
            "/v",
            "SystemUsesLightTheme",
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;

    if !output.status.success() {
        // Missing value (older Windows, or a stripped-down profile) — the
        // key documents Windows' own default as dark.
        return None;
    }

    let text = String::from_utf8_lossy(&output.stdout);
    let line = text.lines().find(|l| l.contains("SystemUsesLightTheme"))?;
    let hex = line.split_whitespace().last()?;
    let value = u32::from_str_radix(hex.trim_start_matches("0x"), 16).ok()?;
    Some(if value != 0 {
        AmbientTheme::Light
    } else {
        AmbientTheme::Dark
    })
}

/// Quota state. Thresholds match the auto-switch defaults.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum State {
    /// Healthy — rendered monochrome, no colour.
    Ok,
    /// >= 75% on the binding window.
    Caution,
    /// >= 90% on the binding window.
    Critical,
    /// A switch is in flight.
    Switching,
    /// Usage data is too old to trust, or the environment is unreachable.
    Stale,
    /// No accounts configured yet.
    Unconfigured,
}

impl State {
    /// Classify by utilisation of the worst (binding) window.
    pub fn from_utilisation(pct: f32) -> Self {
        if pct >= 90.0 {
            State::Critical
        } else if pct >= 75.0 {
            State::Caution
        } else {
            State::Ok
        }
    }

    /// Foreground colour for the rings, tuned for the ambient
    /// taskbar background.
    ///
    /// Dark-taskbar values are sRGB, matching the `--ink` / `--caution` /
    /// `--danger` tokens in `src/styles/tokens.css` (night theme). Light-
    /// taskbar values are the *same* design system's **day**-theme tokens —
    /// `--ink`, `--caution`, `--danger`, `--muted` under `prefers-color-
    /// scheme: light` — converted from oklch to sRGB, since those are
    /// already the app's contrast-checked choices for ink on a light
    /// surface. Plain amber (`#E8A53A`) or the resting bone tone read as
    /// near-invisible on white; the day tokens are deliberately darker and
    /// more saturated for exactly that reason.
    fn ink(self, theme: AmbientTheme) -> Color {
        match theme {
            AmbientTheme::Dark => match self {
                // oklch(0.945 0.006 90) — night --ink
                State::Ok | State::Switching => Color::from_rgba8(0xEE, 0xEC, 0xE7, 255),
                // oklch(0.790 0.145 75) — night --caution
                State::Caution => Color::from_rgba8(0xE8, 0xA5, 0x3A, 255),
                // oklch(0.640 0.190 27) — night --danger
                State::Critical => Color::from_rgba8(0xE0, 0x5A, 0x47, 255),
                // dimmed bone
                State::Stale | State::Unconfigured => Color::from_rgba8(0x88, 0x86, 0x82, 255),
            },
            AmbientTheme::Light => match self {
                // oklch(0.220 0.006 250) — day --ink
                State::Ok | State::Switching => Color::from_rgba8(0x19, 0x1B, 0x1D, 255),
                // oklch(0.500 0.140 65) — day --caution
                State::Caution => Color::from_rgba8(0x97, 0x4D, 0x00, 255),
                // oklch(0.500 0.190 27) — day --danger
                State::Critical => Color::from_rgba8(0xB7, 0x19, 0x1C, 255),
                // oklch(0.470 0.006 250) — day --muted
                State::Stale | State::Unconfigured => Color::from_rgba8(0x58, 0x5B, 0x5E, 255),
            },
        }
    }

    /// Radius of the middle dot as a share of the icon: the colour-free half of
    /// the state, and the only half macOS shows.
    fn dot(self) -> f32 {
        match self {
            State::Caution => 0.055,
            State::Critical => 0.09,
            _ => 0.0,
        }
    }
}

/// What to draw.
#[derive(Debug, Clone, Copy)]
pub struct IconSpec {
    /// The fullest limit, 0..=100: what the state and the hover text go by.
    pub utilisation: Option<f32>,
    /// Used percentages, outer ring first. The second is empty with one limit.
    pub rings: [Option<f32>; 2],
    /// Fill the rings with what is left instead of what is used.
    pub left: bool,
    pub state: State,
    /// Rotation of the arc for the switching animation, in turns (0.0..1.0).
    pub spin: f32,
    /// Ambient OS taskbar/menu-bar background — see the module docs. Not the
    /// app's own day/night setting.
    pub theme: AmbientTheme,
}

impl IconSpec {
    pub fn resting(utilisation: f32, theme: AmbientTheme) -> Self {
        Self {
            utilisation: Some(utilisation),
            rings: [Some(utilisation), None],
            state: State::from_utilisation(utilisation),
            ..Self::blank(State::Ok, theme)
        }
    }

    pub fn unconfigured(theme: AmbientTheme) -> Self {
        Self::blank(State::Unconfigured, theme)
    }

    /// No reading to show, in the given state.
    pub fn blank(state: State, theme: AmbientTheme) -> Self {
        Self {
            utilisation: None,
            rings: [None, None],
            left: SHOW_LEFT.load(Ordering::Relaxed),
            state,
            spin: 0.0,
            theme,
        }
    }

    /// The percentage as the user chose to see it.
    pub fn shown(&self, used: f32) -> f32 {
        let used = used.clamp(0.0, 100.0);
        if self.left {
            100.0 - used
        } else {
            used
        }
    }

    /// A cheap identity for the rendered result: the icon is only redrawn when
    /// this changes, including when the taskbar theme or the setting does.
    pub fn cache_key(&self) -> u64 {
        let whole = |p: Option<f32>| p.map_or(-1, |p| p.round() as i64);
        let mut hasher = DefaultHasher::new();
        (
            whole(self.utilisation),
            self.rings.map(whole),
            self.left,
            self.state as u8,
            (self.spin * 12.0).round() as i64,
            matches!(self.theme, AmbientTheme::Light),
        )
            .hash(&mut hasher);
        hasher.finish()
    }
}

/// Render an RGBA8 icon of `size` x `size` pixels.
///
/// Returns **straight** (non-premultiplied) RGBA, which is what
/// `tauri::image::Image` expects. tiny-skia works in premultiplied space, so
/// the buffer is demultiplied on the way out — without this the anti-aliased
/// edge of the arc renders too dark.
pub fn render(spec: IconSpec, size: u32) -> Vec<u8> {
    let mut pm = Pixmap::new(size, size).expect("non-zero icon size");
    let s = size as f32;
    let two = spec.rings[1].is_some();
    let width = s * if two { 0.14 } else { 0.17 };
    let outer = s / 2.0 - width / 2.0 - s * 0.03;
    let radii = [outer, outer - width - s * 0.07];
    let ink = spec.state.ink(spec.theme);
    let mut faint = ink;
    faint.set_alpha(0.28);

    for (index, r) in radii.into_iter().take(if two { 2 } else { 1 }).enumerate() {
        match spec.state {
            // No reading: dotted, as in the widget, never an empty ring.
            State::Stale | State::Unconfigured => {
                draw_ring(&mut pm, r, 0.0, 1.0, s * 0.11, ink, true)
            }
            State::Switching => {
                draw_ring(&mut pm, r, 0.0, 1.0, width, faint, false);
                draw_ring(&mut pm, r, spec.spin, 0.25, width, ink, false);
            }
            _ => {
                let used = spec.rings[index].unwrap_or(0.0);
                let colour = State::from_utilisation(used).ink(spec.theme);
                let mut track = State::Ok.ink(spec.theme);
                track.set_alpha(0.28);
                draw_ring(&mut pm, r, 0.0, 1.0, width, track, false);
                draw_ring(
                    &mut pm,
                    r,
                    0.0,
                    spec.shown(used) / 100.0,
                    width,
                    colour,
                    false,
                );
            }
        }
    }

    let (mid, mut path) = (s / 2.0, PathBuilder::new());
    if spec.state == State::Unconfigured {
        // A plus: click to add an account.
        let (arm, thick) = (s * 0.17, s * 0.045);
        for (w, h) in [(arm, thick), (thick, arm)] {
            if let Some(r) = tiny_skia::Rect::from_ltrb(mid - w, mid - h, mid + w, mid + h) {
                path.push_rect(r);
            }
        }
    } else if spec.state.dot() > 0.0 {
        path.push_circle(mid, mid, s * spec.state.dot());
    }
    if let Some(path) = path.finish() {
        pm.fill_path(
            &path,
            &paint(ink),
            FillRule::Winding,
            Transform::identity(),
            None,
        );
    }

    demultiply(pm)
}

fn paint(colour: Color) -> Paint<'static> {
    let mut paint = Paint::default();
    paint.set_color(colour);
    paint.anti_alias = true;
    paint
}

/// Convert tiny-skia's premultiplied buffer to straight RGBA.
fn demultiply(pm: Pixmap) -> Vec<u8> {
    let mut out = Vec::with_capacity(pm.pixels().len() * 4);
    for px in pm.pixels() {
        let c = px.demultiply();
        out.extend_from_slice(&[c.red(), c.green(), c.blue(), c.alpha()]);
    }
    out
}

/// One ring, or part of one, clockwise from 12 o'clock.
fn draw_ring(
    pm: &mut Pixmap,
    r: f32,
    start: f32,
    sweep: f32,
    width: f32,
    colour: Color,
    dotted: bool,
) {
    if sweep <= 0.005 {
        return;
    }
    let mid = pm.width() as f32 / 2.0;
    // Whole gaps only, so the dots meet up at the top.
    let gap = std::f32::consts::TAU * r / (std::f32::consts::TAU * r / (width * 2.0)).round();
    let stroke = Stroke {
        width,
        line_cap: if dotted || sweep < 1.0 {
            LineCap::Round
        } else {
            LineCap::Butt
        },
        dash: dotted
            .then(|| StrokeDash::new(vec![0.01, gap - 0.01], 0.0))
            .flatten(),
        ..Default::default()
    };
    if let Some(path) = arc_path(mid, mid, r, start, sweep) {
        pm.stroke_path(&path, &paint(colour), &stroke, Transform::identity(), None);
    }
}

/// Build a circular arc starting at 12 o'clock, clockwise.
/// `start` and `sweep` are in turns.
fn arc_path(cx: f32, cy: f32, r: f32, start: f32, sweep: f32) -> Option<tiny_skia::Path> {
    const TAU: f32 = std::f32::consts::TAU;
    // Flatten to line segments; at icon sizes the error is far below a pixel.
    let steps = ((sweep.abs() * 96.0).ceil() as usize).max(2);
    let mut pb = PathBuilder::new();
    for i in 0..=steps {
        let t = start + sweep * (i as f32 / steps as f32);
        let a = t * TAU - TAU / 4.0; // rotate so 0 turns == 12 o'clock
        let (x, y) = (cx + r * a.cos(), cy + r * a.sin());
        if i == 0 {
            pb.move_to(x, y);
        } else {
            pb.line_to(x, y);
        }
    }
    pb.finish()
}

#[cfg(test)]
mod tests {
    use super::*;

    const THEMES: [AmbientTheme; 2] = [AmbientTheme::Dark, AmbientTheme::Light];
    /// 44 is the macOS tray size, 32 the Windows/Linux one (see `poller.rs`).
    const SIZES: [u32; 6] = [16, 20, 24, 32, 44, 64];

    fn luma(c: Color) -> f32 {
        0.299 * c.red() + 0.587 * c.green() + 0.114 * c.blue()
    }

    /// Same reading, different state — isolates the state encoding.
    fn spec_with(state: State, theme: AmbientTheme) -> IconSpec {
        IconSpec {
            utilisation: Some(50.0),
            rings: [Some(50.0), None],
            ..IconSpec::blank(state, theme)
        }
    }

    /// What macOS actually keeps of a template image: the alpha channel.
    fn alpha_mask(spec: IconSpec, size: u32) -> Vec<u8> {
        render(spec, size).chunks(4).map(|px| px[3]).collect()
    }

    fn coverage(spec: IconSpec, size: u32) -> usize {
        alpha_mask(spec, size).iter().filter(|a| **a > 0).count()
    }

    #[test]
    fn classifies_by_binding_window() {
        assert_eq!(State::from_utilisation(0.0), State::Ok);
        assert_eq!(State::from_utilisation(74.9), State::Ok);
        assert_eq!(State::from_utilisation(75.0), State::Caution);
        assert_eq!(State::from_utilisation(89.9), State::Caution);
        assert_eq!(State::from_utilisation(90.0), State::Critical);
        assert_eq!(State::from_utilisation(100.0), State::Critical);
    }

    #[test]
    fn renders_every_size_without_panicking() {
        for theme in THEMES {
            for size in [16u32, 20, 24, 32, 48, 64] {
                let out = render(IconSpec::resting(61.0, theme), size);
                assert_eq!(out.len(), (size * size * 4) as usize);
            }
        }
    }

    #[test]
    fn cache_key_changes_with_value_and_state() {
        let a = IconSpec::resting(61.0, AmbientTheme::Dark);
        let b = IconSpec::resting(62.0, AmbientTheme::Dark);
        let c = IconSpec::resting(91.0, AmbientTheme::Dark);
        assert_ne!(a.cache_key(), b.cache_key());
        assert_ne!(b.cache_key(), c.cache_key());
        // Sub-integer noise must not invalidate the cache.
        assert_eq!(
            IconSpec::resting(61.2, AmbientTheme::Dark).cache_key(),
            IconSpec::resting(61.4, AmbientTheme::Dark).cache_key()
        );
    }

    #[test]
    fn cache_key_changes_with_ambient_theme() {
        // A taskbar theme flip must force a redraw, or the icon can be left
        // rendered in the wrong (near-invisible) contrast.
        let dark = IconSpec::resting(61.0, AmbientTheme::Dark);
        let light = IconSpec::resting(61.0, AmbientTheme::Light);
        assert_ne!(dark.cache_key(), light.cache_key());

        let dark_unconf = IconSpec::unconfigured(AmbientTheme::Dark);
        let light_unconf = IconSpec::unconfigured(AmbientTheme::Light);
        assert_ne!(dark_unconf.cache_key(), light_unconf.cache_key());
    }

    #[test]
    fn healthy_icon_is_near_neutral_in_both_themes() {
        // The design contract: no colour at rest, in either ambient theme.
        for theme in THEMES {
            let ink = State::Ok.ink(theme);
            let (r, g, b) = (ink.red(), ink.green(), ink.blue());
            let spread = [r, g, b].iter().cloned().fold(f32::MIN, f32::max)
                - [r, g, b].iter().cloned().fold(f32::MAX, f32::min);
            assert!(
                spread < 0.05,
                "{theme:?}: resting ink should be near-neutral, spread was {spread}"
            );
        }
    }

    #[test]
    fn healthy_ink_inverts_lightness_between_themes() {
        // The actual bug: on a light taskbar the healthy ink must be a dark
        // neutral, not the near-white bone used on a dark taskbar.
        let on_dark_taskbar = State::Ok.ink(AmbientTheme::Dark);
        let on_light_taskbar = State::Ok.ink(AmbientTheme::Light);
        assert!(
            luma(on_dark_taskbar) > 0.8,
            "healthy ink on a dark taskbar should be near-white"
        );
        assert!(
            luma(on_light_taskbar) < 0.3,
            "healthy ink on a light taskbar should be near-black"
        );
    }

    #[test]
    fn caution_and_critical_are_darkened_for_light_taskbars() {
        // Amber (#E8A53A) and the dark-taskbar red are both weak on white;
        // the light-taskbar variants must be meaningfully darker.
        assert!(
            luma(State::Caution.ink(AmbientTheme::Light))
                < luma(State::Caution.ink(AmbientTheme::Dark))
        );
        assert!(
            luma(State::Critical.ink(AmbientTheme::Light))
                < luma(State::Critical.ink(AmbientTheme::Dark))
        );
        // And still legibly lighter than pure black, i.e. not collapsed to ink.
        assert!(luma(State::Caution.ink(AmbientTheme::Light)) > 0.05);
        assert!(luma(State::Critical.ink(AmbientTheme::Light)) > 0.05);
    }

    #[test]
    fn quota_states_are_distinguishable_without_colour() {
        // The property that matters on macOS: template rendering keeps only
        // alpha, so the masks alone must already tell the states apart.
        let states = [State::Ok, State::Caution, State::Critical];
        for theme in THEMES {
            for size in SIZES {
                let masks: Vec<_> = states
                    .iter()
                    .map(|s| alpha_mask(spec_with(*s, theme), size))
                    .collect();
                for i in 0..masks.len() {
                    for j in (i + 1)..masks.len() {
                        assert_ne!(
                            masks[i], masks[j],
                            "{theme:?}@{size}px: {:?} and {:?} render identically in alpha",
                            states[i], states[j]
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn state_ramp_is_distinguishable_within_each_theme() {
        for theme in THEMES {
            let colors = [
                State::Ok.ink(theme),
                State::Caution.ink(theme),
                State::Critical.ink(theme),
                State::Stale.ink(theme),
            ];
            for i in 0..colors.len() {
                for j in (i + 1)..colors.len() {
                    let a = colors[i];
                    let b = colors[j];
                    let dist = ((a.red() - b.red()).powi(2)
                        + (a.green() - b.green()).powi(2)
                        + (a.blue() - b.blue()).powi(2))
                    .sqrt();
                    assert!(
                        dist > 0.08,
                        "{theme:?}: states {i} and {j} are too close ({dist})"
                    );
                }
            }
        }
    }
}
