# Changelog

All notable changes to CC Logins are recorded here.

Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versioning
follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

At `0.x` the public contract is the on-disk shape — the account vault layout, the
settings file, and the usage-history database schema — plus the supported OS matrix.
A breaking change to any of those bumps the minor version, since major is pinned at 0.

## [Unreleased]

### Added

- **API-key accounts in dollars.** An account added with a Console key (`sk-ant-usr-…`, or a
  classic `sk-ant-api-…` API key) now shows spend instead of empty 5-hour and weekly cards: this month (with its reset), today, the last 7 days, daily
  bars, and the top models. Figures are exact from your organisation's cost report when you add
  an Admin key to the account, and otherwise estimated from Claude Code's logs on this machine.
  You can set a monthly limit and enter your credit balance; spend is taken off it from then on.
- Auto-switch treats an API-key account as a fallback. It moves there only when every subscription
  is known to be at its limit, never on an unknown reading. It moves back as soon as a subscription
  has quota again, and stops using the account once a limit you set is reached.
- **The notch**: a dock on the right edge of the primary screen, now the primary surface. Collapsed
  it is a column of usage rings (up to five accounts as five rings; with more, four rings and "+N",
  so it never grows past five rows; accounts held out of rotation are dropped first, then the
  active and high-usage ones are kept); resting the pointer on it opens a
  read-only peek, and a click expands it to what the tray popover shows. Esc, the collapse button
  or clicking elsewhere fold it back; it never hides itself. While an automatic switch is armed the
  peek opens by itself with the countdown, **Switch now** (which switches) and **Hold 1h**.
- A **drag grip** along the bottom of the notch moves it up and down the right edge, by pointer or
  keyboard; the position is saved once per move.
- A **notch menu** (right-click, or the **⋯** button): Open CC Logins, Settings, Hide notch, Quit.
- **Settings → Display → Show the notch**, with a note when it can't be shown.
- **Quit CC Logins** in Settings → About and in the command palette.
- **Settings → Privacy & data → Skip Claude Code's "session belongs to another account" prompt**, on by
  default. Since Claude Code 2.1.333 a running session stops with that prompt when a switch changes the
  login. With this on, the app adds `env.CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG = "1"` to Claude Code's
  `settings.json` (`~/.claude`, or `CLAUDE_CONFIG_DIR`) and sets it on the `claude` commands it starts, so
  running sessions carry on. It needs Claude Code 2.1.337 or later, and says so when yours is older (or
  that it can't tell). The file is edited in place, never written out again: every other byte stays,
  including key order, line endings, indent, number spellings and duplicate entries. A value you set
  yourself (even `"0"`) is never changed; a file that isn't valid JSON, or has a shape the app doesn't edit
  (an `env` that isn't an object, a repeated key), is left alone and reported. Turning it off removes only
  what the app added, found through a record it keeps (`account-dialog.json`), in every file the record
  names, and says so, with a **Retry**, if that couldn't finish. Continuing a session under another
  account shares its conversation history with that account. The settings file gains one more additive
  field, `skipAccountDialog` (default `true`, including for an existing install).

### Changed

- The tray icon is hidden while the notch is on, and only then: when the notch is off, unsupported
  (Linux on a Wayland session) or not confirmed on screen with its page ready, the tray icon and
  popover work as before. The app re-checks every 30 seconds and restores the tray after two failed checks in a row.
- On macOS, while the notch is showing, the Dock icon is shown only while the main window is open.
- On Linux the notch is an opaque rectangle instead of a curved, transparent window.
- The settings file gains two additive fields, `notchEnabled` (default `true`, including for an
  existing install) and `notchOffset`. Saving the notch's position does not cancel an armed
  auto-switch.
- Settings: the open-at-login description no longer mentions the tray.
- The notch: a notch shown again after a long hide keeps the tray icon until its page reports in
  again; a page reload while it is up gets its five seconds at once; the macOS grip zone follows the
  drawn grip of a short notch (one ring, or the first-run "+"), which now reports its real height; the
  menu's end is matched to the menu it belongs to (an additive `x-notch-menu-request` header and a
  `notch://menu-closed` payload of the request's number, `null` as before when none was sent); numbers
  of held-out accounts keep 4.5:1 contrast in the danger and caution colours; a list of rings that
  scrolls on a short screen shows a fade at the edge it continues past, with "+N" kept whole; About's
  buttons are as wide as their label; the palette hides *Refresh usage now* and the auto-switch hold
  and off actions while there is no account.

### Fixed

- An active API-key account no longer reads as "usage unknown". Before, after a few polls,
  auto-switch would move away from it, and the coverage headline was marked stale.
  Console keys are still stored and used exactly as before; accounts already added with one are
  recognised on the next launch.
- The spend estimate updates on every poll instead of every 30 minutes. It counts each reply at
  its final size (it was missing part of the output), and keeps counting while cc-logins is
  closed, as long as the same account is still the one in use.

### Notes

- Rolling back to 0.3.0 is safe: 0.3.0 ignores the two new fields and drops them the next time it
  saves its settings, and the tray icon is the surface again.
- `"notchEnabled": false` in `settings.json` turns the notch off if the app can't be used to do it.

## [0.3.0] - 2026-10-09

A redesign. Switching works exactly as before: the selected account's saved login is swapped into
Claude Code, and sessions already running move to it on their next request.

### Changed

- **Home** replaces Accounts and the top of the old Dashboard: when your coverage runs out, the
  account in use, the best next one, a 12-hour coverage timeline with the predicted auto-switch,
  and one accounts table with pace, projected run-out and reset times.
- **History** is the old Dashboard, focused on the past.
- **Tray popover**: pace, projected run-out, best next account, a visible Switch, and an
  Off / On / Hold 1h control. The tray menu lists accounts and switches in one click.
- **Settings** regrouped. Auto-switch reads as one sentence with a live preview; notifications,
  open at login, history retention, cooldown and used/left display are working controls.

### Added

- Rename, remove and reorder accounts; Ctrl/Cmd+K command palette; undo after a switch.

### Fixed

- The tray popover could open as a thin sliver on Windows.
- On Windows, saving a file could fail while another program briefly held it open.

### Migration

- If you ran a 0.4 test build, the logins it moved into `~/.cc-logins/profiles/` are saved back
  once at first start, after checking each one is the right account. The folders are left as
  they are.

## [0.2.6] - 2026-10-06

### Fixed

- The Linux AppImage would not start for a user other than the one who mounted it, failing with
  "Permission denied". That is how `firejail --appimage` runs AppImages, and how the AppImage
  catalog tests them. Its internal launcher, `AppRun.wrapped`, was packaged with mode `0770`
  because of a Tauri bundler issue (tauri-apps/tauri#16155). The release build now packages it
  as `0755`, and a release fails if any file in the AppImage is usable only by its owner.
- GitHub now recognises the license as MIT. `LICENSE` holds only the MIT text, and the notice for
  third-party code moved to `NOTICE`, which the installers include.

## [0.2.5] - 2026-08-29

### Fixed

- 0.2.4's Keychain fix introduced a new re-prompt of its own: writing to a Keychain item that
  already existed passed `-T /usr/bin/security` to pin trust, but on an *existing* item that flag
  is an access-control **write**, not a no-op — macOS asks for the login password every single
  time, even when the trusted-app list wouldn't change ("'security' wants to change some
  permissions for..."). Confirmed live (repeatable on every write) and independently by other
  projects hitting the identical dialog. Writes no longer pass `-T`: a fresh item is already
  trusted for the binary that created it, so nothing else was needed for the no-prompt goal
  0.2.4 was after. Pre-existing items already carrying that ACL entry are unaffected either way.

## [0.2.4] - 2026-08-24

### Fixed

- On macOS, the app could re-prompt for Keychain access on nearly every launch after a rebuild
  or update, because it talked to Security.framework in-process — making each new build a
  distinct, unsigned Keychain "creator" macOS had never granted access to before. Keychain
  access now shells out to `/usr/bin/security`, the same stable, Apple-signed binary every
  build uses, matching how Claude Code and the original `claude-swap` do it. Known caveat: macOS
  26 has been independently reported to truncate very long `security` CLI output — not yet
  verifiable on hardware here.
- A Keychain read that returned a non-empty but structurally invalid value (truncated, or
  corrupted — Anthropic tracks a live report of concurrent-write Keychain corruption in
  `anthropics/claude-code#86616`) was accepted outright as the active credential instead of
  falling back to the plaintext credentials file the way a Keychain read failure already does.
- The update-available OS notification could silently stop firing forever after its first
  attempt, on every platform: the app marked a version "announced" before confirming the
  notification actually sent, so a single denied or failed attempt (plausible on first run)
  permanently suppressed all future retries with no record of what happened. It's now marked
  only once the OS confirms delivery, and a failure is logged instead of swallowed. Note: macOS
  grants notification authorization only to code-signed apps, so this build (unsigned, like the
  Keychain caveat above) will not show OS notifications there regardless of this fix; Windows
  notifications require the app be launched from an installed Start Menu shortcut, a Tauri/OS
  limitation this app can't work around on its own.
- The "update available" indicator by Settings was a bare, unlabeled 6px dot with no visible
  text or tooltip, and reused the color reserved for interactive controls — genuinely hard to
  notice and impossible to interpret. It's now a small labeled pill ("Update", with a tooltip
  naming the version), following the same labeled-badge convention used everywhere else in the
  app, with its own color token instead of borrowing one that already meant something else.

## [0.2.3] - 2026-08-21

### Added

- A **Claude binary** field in Settings for pointing the app at a `claude` installed somewhere
  discovery can't reach, with inline validation showing the resolved path and how it was found.
  The About panel shows the same resolution. `~` in the path is expanded.

### Fixed

- On macOS, the app launched from the Dock or Finder would report "Claude Code isn't installed"
  even when installed, because graphical launch inherits a minimal `PATH` that excludes shell
  startup additions like `~/.local/bin`. The app now searches standard installation locations
  automatically, and the `CC_LOGINS_CLAUDE_BIN` environment variable provides an escape hatch
  for non-standard installs. Error messages now name exactly what was searched.

## [0.2.2] - 2026-08-20

### Fixed

- Automatic update checks no longer slip by an extra day when a scheduled check runs slightly early or while offline.
- The updater now shows concise changelog highlights instead of the full GitHub release-page instructions.

## [0.2.1] - 2026-07-31

### Fixed

- A console window flashed open and shut on Windows roughly once a minute, for as long as
  the app was running. The tray icon asks the OS for the taskbar theme as it repaints, and
  refreshing that answer shells out to `reg query` — which, spawned from a windowed
  process, gets a console of its own unless told not to. Nothing was wrong with the
  reading; it just announced itself every time. The sign-in terminal is unaffected, since
  that one is meant to be seen.
- A user with a Claude subscription, already signed into Claude Code, opened the app and
  was told "No accounts yet". The heading is about this app's own vault, but it reads as a
  claim about the user — and the one-click button that would have fixed it sat underneath
  the full sign-in flow. First run now detects an existing login and promotes "Add my
  current login" to the first action.

## [0.2.0] - 2026-07-29

### Added

- A Dashboard home screen, and the app now opens on it. It answers the question no
  per-account view can: where the fleet stands as a whole. A pooled runway estimate says
  how long every account together lasts at the current burn rate, one row per account
  carries a sparkline and its 7-day figure, and a reset stagger plots every account's
  5-hour window on one clock — a vertical slice with no headroom in it is the stretch that
  strands you, and nothing else surfaces it.
- Per-account detail opens **in place** beneath its own row, so the rest of the fleet stays
  on screen to compare against: the 5-hour and 7-day windows plotted apart, per-model
  weekly limits, and a heatmap of when that account actually runs hot. One range control
  scopes every panel on the screen.
- A load-balance grid showing each account's daily peak, which answers whether the rotation
  is spreading work or quietly draining one account — a question no per-account chart can.
- A findings section that says in words what the charts imply: which account is carrying
  the fleet, how often one reached its limit, whether the resets cluster.
- A clock-format setting. Times were following the OS in some views and not others;
  12-hour, 24-hour and system are now one choice that every view obeys.
- Support for enterprise accounts, which are limited by a monthly spend cap instead of
  5-hour and 7-day windows. These report no rate-limit windows at all, so until now they
  showed no usage anywhere and could never be switched away from however much of the cap
  was gone. The cap now counts as a real limit — auto-switch, exhaustion and recovery all
  see it — and appears on every screen that shows usage, with an `[E]` badge marking the
  account. It stays out of the pooled runway, which projects hours and would be swamped by
  a monthly figure.
- Last-known usage survives a failed fetch. Readings are cached, so opening the app during
  a cold start, a network blip or a rate-limit backoff shows what was true a moment ago
  with its age, instead of a screen of blanks. How long a reading stays trusted depends on
  why the fetch failed: a rate-limit response says nothing about your quota, so the figures
  hold until the window they describe resets; any other failure gets an hour. Past that the
  reading is dropped rather than shown, because a stale number that looks live is worse
  than an honest gap.

- In-app updates. The app checks GitHub for a newer release shortly after launch and then
  once a day, notifies you once per version, and shows a dot on Settings while one is
  waiting. Settings → About installs it: the download is verified against a signing key
  compiled into this build, then the app restarts.

  Automatic checking is a setting and can be turned off, leaving the manual check working.
  Installing is refused while a switch is running, is about to run, or while credential
  recovery is outstanding — an update restarts the app, and that must not interrupt a
  credential rotation.

  Because an update arrives through the app rather than a browser download, it carries no
  mark of the web and never reaches Windows SmartScreen. The first install still warns;
  every update after it does not.

  `0.1.0` has no updater, so upgrading from it has to be done by hand once.

### Changed

- Installers carry the app's own identity. The Windows installer has a branded header and
  welcome panel and its icon on both the installer and the uninstaller; the macOS disk
  image opens on a laid-out window rather than a bare volume. The Windows installer still
  installs per-user, so it never asks for administrator rights.
- The rotation control on each account row is a labelled Enable/Disable button rather than
  a bare switch. It sits beside Switch and Re-login, and a lone toggle among buttons read
  as an odd one out.
- This project is presented on its own terms. The upstream tool it was ported from is no
  longer named in the README, the settings copy or log messages, and the app no longer
  reads or writes that tool's store. Attribution is unchanged: the MIT notice and its
  copyright line are intact in LICENSE.

### Fixed

- The dashboard could not be read. Measured against the running app rather than judged by
  eye: the reset stagger drew its replenished stretch at 1.19:1 against the background
  where meaningful graphics need 3:1, and no opacity reached it — so a band now carries a
  neutral outline for its extent and fills only the consumed part. The "no samples" cells
  in the heatmap sat at 1.22:1, making the one distinction that grid exists to draw
  invisible, and every in-chart label was below the 4.5:1 text minimum.
- Heatmap rows read `Night`/`Morning`/`Afternoon`/`Evening` instead of `Nig`/`Mor`/`Aft`/`Eve`.
- Sample data ages with the clock. Every instant in the demo fixture was hardcoded, so
  once those dates passed a first-run user saw every countdown collapsed to "now" and every
  account drawn as fully replenished.
- Usage readings for an account with no rate-limit windows were recorded as a measured
  zero. Every reading of an enterprise account was stored as "idle" and drawn on the charts
  as a flat, fictional line. Unknown is now a gap in the record rather than a zero in it.
- The rate-limit backoff reacted to the wrong events. It fired whenever any account failed
  to read this tick — a dropped connection counted — and cleared one tick after a genuine
  refusal. It now reacts to real rate-limit responses over the full window, and honours the
  server's own retry hint with a margin rather than retrying at the exact instant it names.
- Relaunching no longer assumes a rested token. The endpoint budgets requests over a
  trailing hour that capacity ages out of, and every launch used to start as though none
  had been spent, so a machine that restarted often spent the hour on launches alone.
- The pooled-capacity bar reported "0%" when no usage could be read at all, which asserts
  no capacity left where the truth is that nothing is known yet.
- Long account names wrapped a row to five lines, and end labels on the fleet chart were
  clipped below the axis. Charts no longer stretch their own type when the window widens,
  and every screen now uses the whole window rather than a fixed column.

## [0.1.0] - 2026-07-29

### Added

- Tray application showing 5-hour and 7-day quota per Claude Code account, with a
  live tray icon rasterised at runtime rather than a static image.
- Manual and automatic switching between accounts. Auto-switch is off by default and
  gives a 60-second cancellable countdown before it fires.
- Local usage history in SQLite, with burn-rate charts over days and weeks.
- Interactive sign-in that runs `claude auth login` in an isolated
  `CLAUDE_CONFIG_DIR`, so the live login is never disturbed.
- In-place re-login for rejected OAuth accounts. The selected slot, alias, and
  account metadata are preserved, and the replacement is accepted only when
  the isolated login resolves to the same account identity.
- WSL awareness on Windows: native and per-distro logins are detected as separate
  environments, and a stopped distro is never woken by a background poll.
- Refresh control on the Accounts screen and in the tray popover, rate-limited in the
  backend so it cannot outpace the poller.
- Day / night / system theme.
- Cross-process file locking for account, credential, and configuration stores, verified by
  Rust/Rust and protocol-level interoperability tests.
- Recoverable account switching with Claude Code-compatible credential/config locks,
  protected before-images, a secret-free durable journal, exact rollback, startup
  recovery, an explicit `recoveryRequired` UI state, and backend-enforced blocking
  of every credential or account-registry mutation until recovery succeeds.
- Switch-time credential provenance checks: live bytes proven
  to belong to a different or recycled account are preserved in the unclaimed safety
  store and never written over the configured outgoing slot; an unavailable identity
  oracle retains fail-open rotation behavior.
- Active usage attribution: a credential accepted by the usage
  endpoint is not assigned to the configured slot when the profile oracle proves it
  belongs to another account; definitive lineage verdicts are memoized, while partial
  or unavailable oracle results remain retryable.
- Active OAuth recovery: expired or server-rejected active
  generations refresh under Claude-compatible credential locks, recheck account and
  lineage ownership before consuming a grant, and persist the successor to both the live
  credential and its slot backup. Exact `invalid_grant` results remain generation-bound.
- Active recovery now restores a definitively wiped live OAuth store from the slot backup, keeps
  read failures distinct from genuine absence, and shares the inactive path's per-account lease so
  a concurrent snapshot cannot consume the same rotating grant twice.

### Security

- Stored credentials carry a self-describing envelope recording the protection
  actually applied: DPAPI on Windows, Keychain on macOS, and an unencrypted `0600`
  file on Linux. Linux is a known gap and the envelope says so rather than implying
  otherwise.
- Builds are unsigned. See [SECURITY.md](SECURITY.md).

[Unreleased]: https://github.com/yashsoni369/cc-logins/compare/v0.3.0...HEAD
[0.3.0]: https://github.com/yashsoni369/cc-logins/compare/v0.2.6...v0.3.0
[0.2.6]: https://github.com/yashsoni369/cc-logins/compare/v0.2.5...v0.2.6
[0.2.5]: https://github.com/yashsoni369/cc-logins/compare/v0.2.4...v0.2.5
[0.2.4]: https://github.com/yashsoni369/cc-logins/compare/v0.2.3...v0.2.4
[0.2.3]: https://github.com/yashsoni369/cc-logins/compare/v0.2.2...v0.2.3
[0.2.2]: https://github.com/yashsoni369/cc-logins/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/yashsoni369/cc-logins/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/yashsoni369/cc-logins/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/yashsoni369/cc-logins/releases/tag/v0.1.0
