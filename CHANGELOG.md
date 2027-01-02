# Changelog

All notable changes to CC Logins are recorded here.

Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versioning
follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

At `0.x` the public contract is the on-disk shape — the account vault layout, the
settings file, and the usage-history database schema — plus the supported OS matrix.
A breaking change to any of those bumps the minor version, since major is pinned at 0.

## [Unreleased]

### Fixed

- **After the first link, a terminal that was already open kept using the old account, and nothing said so.** On Mac
  and Linux a terminal reads links only when it opens. The message after you link a folder now says to open a new
  one, and how to bring an open chat along. **How links work** and the README say it too.

## [0.6.4] - 2027-01-02

Home now shows limits the same way as the widget.

### Changed

- **Home shows the limits of your other accounts as upright bars**, the same as the widget. A limit that hasn't started
  yet says "not started" under its bar.

## [0.6.3] - 2027-01-02

The widget no longer opens when you reach for its handle, and its list is easier to read.

### Changed

- **The open widget and the tray panel show each limit as an upright bar**, with its number and the time it refills.
  The word "resets" is no longer on every line.
- The small widget shows only the rings and the percentages, without "used" or "left" under them.

### Fixed

- **The widget opened while you reached for its handle, so you couldn't drag it.** Now only the rings open it when
  you point at them. A click anywhere on it still does.

## [0.6.2] - 2026-12-28

Clearer steps for the first install on a Mac. The app itself works the same as 0.6.1.

### Fixed

- **On a Mac, the install window said to right-click the app to open it. That stopped working in macOS 15.** It now
  shows the way that works, and the README has a one-line install from Terminal without the warning.
- "Applications" in that window was black on black.

## [0.6.1] - 2026-12-28

Linking a folder now reaches the chats you already have open, and the Folders page says when it can't.

### Changed

- **Linking a folder reaches the chats that are already open.** They use the folder's account from their next
  message, and so does the name in Claude Code's status line. Until now only new terminals did. The first time you
  link a folder, chats opened before that need one restart.
- **Linking no longer changes your `Path` or `.bashrc` on Windows.** A small program goes beside your own `claude`
  instead, where Windows finds it first. What version 0.6.0 added is taken away.
- Plugins, workflows, agent memory, themes, long pastes and the rewind history of a chat are shared with linked
  folders too. MCP servers you add later are handed on within a minute.
- The Folders page is ready when you open it and looks for changes every 15 seconds instead of every minute.

### Added

- **The Folders page says when a link can't do its job.** Next to a folder you see how many open chats won't follow
  and why, when its account is used up or signed out, and what to do. **How links work** has the rules in one place.
- After you link a folder, a message says how many open chats change and how many won't.
- Folders with an API key of their own can't be linked any more, and neither can any folder while Claude Code uses an
  API key or its own `CLAUDE_CONFIG_DIR` on the whole computer. The link had no effect there.
- **Settings → Advanced → Undo folder linking** puts the computer back as it was. The Windows uninstaller does the
  same, also while chats are open.

### Fixed

- **On Linux the app could crash when you added, switched or linked an account.** Its web component crashes on the
  animation between two states of a screen, so Linux has no such animation now.
- Claude asked for permission in linked folders before it read its own long outputs or saved its memory and plans.
- `claude` started from inside a chat used that chat's account in every folder.
- A subfolder of a linked folder was listed as not linked, though it used the linked account.
- Linked folders did nothing in PowerShell and Command Prompt when `claude` was in the `Path` Windows keeps for the
  whole computer.
- A folder could show its old account for up to a minute after you linked it.
- Folders no longer disappear from the page while a file of Claude Code can't be read for a moment.
- The Folders page could wait up to 10 seconds while the app was busy with a sign-in.
- Most folders that said "Not known" under "Last used" now have a date.

## [0.6.0] - 2026-12-27

Sign-ins that can't get stuck, linked folders on Windows, and limits you can read at a glance.

### Added

- **Link a folder to one account on Windows too.** It works like on Mac and Linux: pick an account next
  to the folder, open a new terminal, and `claude` uses it there, in its subfolders and in its git
  worktrees. It works in PowerShell, Command Prompt and Git Bash. A small program named `claude` is put
  first in your user `Path` when you link the first folder and taken away with the last one; it picks
  the account and starts the real Claude Code. If another `claude` comes first on your computer, the
  Folders page says so. Uninstalling the app unlinks everything first. Not for WSL.
- **Cancel sign-in.** The box that waits for a sign-in now has a Cancel button, and hiding it no longer
  leaves you stuck: "Add account" reads "Signing in…" and brings it back. The box also says what to do
  when the browser doesn't open or shows a code.
- **An account that isn't in your list is offered.** When Claude Code uses one, Home and the widget name
  it and let you add it.

### Changed

- **Limits read the same everywhere: 5h, 7d and Fable, each with its percent used and when it resets.** The
  widget, the panel behind the icon, the icon's right-click menu, Home, an account's details and Usage all
  use the same short lines, and show only the limits an account has. Numbers turn orange when little is
  left and red when a limit is used up. Prefer what is left? Settings still flips every number.
- **The widget is simpler.** Closed, it shows a ring and a line for each limit of the account in use. Point
  at it or click it for one plain list of your accounts, with a Switch button on each. It closes by itself
  2 seconds after the pointer leaves.
- **Home shows the account in use as two small graphs**, one for 5h and one for 7d, each with whether it
  will last until it resets. 7d goes by your average since the last reset, so one busy afternoon no longer
  counts as a pace you keep up day and night.
- In the widget and the panel, checking the numbers and opening the app moved into the ⋯ menu. Pausing an
  account is in the app only.
- **Switching away from an account that isn't in your list adds it first**, so you can switch back.
  Until now its sign-in was only set aside, with no way back in the app.
- Accounts added from a token have a **Sign in instead** button that replaces the token with a normal
  sign-in, in the same place in your list.
- A switch or sign-in made outside the app now shows within seconds instead of minutes.
- The app's log says which account was switched to which, and whether by you, by auto-switch or outside
  the app.
- "Is hardly used" on the Usage page waits for 3 days of readings.

### Fixed

- **"Sign in with Claude" could never finish on a Mac.** Claude Code keeps a new sign-in in the
  Keychain there, and the app only looked for a file.
- **The widget never appeared on Linux (X11).** Its window was stuck at a wrong size and stayed empty.
- **A sign-in that broke locked the app for 10 minutes** on Windows and Mac. Closing the window now ends
  the wait at once, and after an error the window stays open so you can read why.
- Signing in again to an account that was added from a token was refused even with the right account, and
  adding it once more made a second row.
- Signing in with the wrong account in the browser now says which account it was and what to do.
- Settings: "Advanced" in the side list opens that section. Search: "Add an account" shows the same
  choices as the button. The widget no longer keeps an empty space under the list after a switch.

## [0.5.0] - 2026-12-26

A Folders page, and each folder can have its own account.

### Added

- **A Folders page** that lists every folder you use Claude Code in, found automatically: which ones have
  a chat open now, how many chats each had in the last 7 days, and when it was last used. Git worktrees
  count as their main folder. It reads Claude Code's own files on this computer, never opens a sign-in,
  and changes nothing. Folders at network addresses (`\\server\…`) and inside WSL are not listed.
- **Link a folder to one account** (Mac and Linux). Pick an account for a folder on the Folders page and
  Claude Code always uses it there, in its subfolders and in its git worktrees; every other folder keeps
  following the account in use. Change or unlink it in the same place, with no second sign-in. A linked
  account is kept out of switching and auto-switch, and its usage stays up to date. Works in zsh
  and bash, from new terminals. Not yet for API keys, or for the account in use: switch to another one first.
- **Adding the sign-in already on this computer now says whose it is**: the email before you add it and the
  account's name after. Adding an account that is already in your list now saves its newest sign-in
  instead of stopping with an error.

### Changed

- **A new logo.** Two C's in the app's blue: the shape around the widget is one, the white arc inside is
  the other. The app icon, the installers and the GitHub picture all use it.

### Fixed

- Adding that sign-in could file it under another account's name when Claude Code's settings still named
  the previous account. The app now checks whose sign-in it is, and adds nothing if the
  two don't match or if the account changes while it is being added.
- Adding the same person's second organisation could overwrite the sign-in saved for the first. Each
  organisation now has its own place in the list.
- If the app's account list was damaged, adding an account could replace the whole list with just that
  one. It now stops and leaves the file alone.
- Switching to an API key on Windows and Linux could fail and block further switches, and an old key could
  come back after switching to a normal sign-in.
- Automatic switching could go quiet for hours once an account reached 100%, or stay on it because the
  other account had only just been left. It now keeps checking at least every 10 minutes, leaves an empty
  account without waiting, keeps its pace near the limit when the window is hidden, and tries another
  account when a switch fails.

## [0.4.0] - 2026-12-25

A redesign for people who aren't developers, and sign-ins that last.

### Added

- **A widget on the right edge of the screen.** A small tab with rings for the account in use: the
  5-hour limit, the week, and Fable if your plan has it. Rest the pointer on it for a quick look, or
  click it for every account with a **Switch** button. Drag it up or down. Right-click it to open the
  app, open Settings, use the icon near the clock instead, or quit.
- **Sign-ins that last.** The sign-in handling now follows
  [claude-swap](https://github.com/realiti4/claude-swap) 1.8, rewritten in Rust. Sign-ins are renewed
  before they run out. A renewed sign-in is saved first, and kept aside if its account can't take it
  yet, so it can't be lost. An older sign-in never replaces a newer one.
- **Sign-in reminders.** A week before a sign-in ends and on its last day, with a button to renew it.
- **API-key accounts in dollars.** An account added with a Console key (`sk-ant-usr-…` or a classic
  `sk-ant-api-…` key) shows what it spent this month, today and in the last 7 days, and on which models.
  The figures are exact if you add an Admin key, and otherwise estimated from Claude Code's logs on this
  computer. You can set a monthly limit and enter your credit balance.
- **Token accounts show what's left.** The usage endpoint refuses accounts added with
  `claude setup-token`, so for those accounts each check sends a one-word message to the smallest Claude
  model and reads the limits from the reply. It uses a tiny part of the account's allowance. Accounts you
  signed in to normally are never checked this way. See the README for all the calls the app makes.
- **Keep open chats going after a switch** (Settings → This computer, on by default). Since Claude Code
  2.1.333 an open chat stops to ask when the account changes. With this on, the app adds
  `env.CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG = "1"` to Claude Code's `settings.json`. Nothing else in the file
  changes, a value you set yourself is left alone, and turning it off removes only what the app added. It
  needs Claude Code 2.1.337 or later. The chat's history is then shared with the account you move to.
- **I mostly use Fable** (Settings → Auto-switch): an account also counts as low when its Fable limit is.
- **Water-like motion**: the widget swells out of the screen edge and settles, and loaders, bars and
  graphs move the same way. Nothing moves when your computer is set to reduce motion.
- **Quit CC Logins** in Settings → About and in Search.

### Changed

- **Home, Usage and Settings are redrawn** in plain words. Every limit shows what is left and the exact
  time it resets.
- **Auto-switch is set by percent used**: "Switch at 90%", on a bar that fills as you use the account.
  Your earlier setting is kept.
- **An API-key account is a last resort for auto-switch.** It moves there only when every subscription
  is known to be at its limit, and back as soon as one resets.
- **The icon near the clock is drawn as rings** instead of a number. It is hidden while the widget is
  showing and comes back by itself if the widget can't be shown, for example on Linux with Wayland.
  The number is in its hover text.
- When Claude refuses a check, the last numbers stay on screen with their age. They are never used to
  decide a switch once they are too old.
- On macOS, while the widget is showing, the Dock icon is shown only while the main window is open.
- Libraries are up to date, with the Rust and JavaScript halves of each Tauri plugin matched.

### Fixed

- A usage check that began before a switch no longer shows the old account's numbers on the new one.
- A slow renewal of one account no longer holds up the window.
- An API-key account in use no longer reads as unknown, so auto-switch doesn't move away from it.
- A switch keeps the order of everything in Claude Code's `~/.claude.json`.
- Search matches whole words from their start. Typing "paste" and pressing Enter could switch accounts
  instead of opening the form to paste a key.

### Notes

- **On disk**: the account folder keeps its layout and gains hidden `.unclaimed-*` files for sign-ins kept
  aside, plus files for API-key spend. `settings.json` gains `notchEnabled`, `notchOffset`,
  `skipAccountDialog` and `countFable`. `account-dialog.json` is new.
- `"notchEnabled": false` in `settings.json` turns the widget off if the app can't be used to do it.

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

[Unreleased]: https://github.com/yashsoni369/cc-logins/compare/v0.6.4...HEAD
[0.6.4]: https://github.com/yashsoni369/cc-logins/compare/v0.6.3...v0.6.4
[0.6.3]: https://github.com/yashsoni369/cc-logins/compare/v0.6.2...v0.6.3
[0.6.2]: https://github.com/yashsoni369/cc-logins/compare/v0.6.1...v0.6.2
[0.6.1]: https://github.com/yashsoni369/cc-logins/compare/v0.6.0...v0.6.1
[0.6.0]: https://github.com/yashsoni369/cc-logins/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/yashsoni369/cc-logins/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/yashsoni369/cc-logins/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/yashsoni369/cc-logins/compare/v0.2.6...v0.3.0
[0.2.6]: https://github.com/yashsoni369/cc-logins/compare/v0.2.5...v0.2.6
[0.2.5]: https://github.com/yashsoni369/cc-logins/compare/v0.2.4...v0.2.5
[0.2.4]: https://github.com/yashsoni369/cc-logins/compare/v0.2.3...v0.2.4
[0.2.3]: https://github.com/yashsoni369/cc-logins/compare/v0.2.2...v0.2.3
[0.2.2]: https://github.com/yashsoni369/cc-logins/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/yashsoni369/cc-logins/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/yashsoni369/cc-logins/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/yashsoni369/cc-logins/releases/tag/v0.1.0
