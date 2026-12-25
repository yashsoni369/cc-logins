<div align="center">

<img src="src-tauri/icons/128x128.png" alt="" width="96" height="96" />

# CC Logins

**Quota visibility and account switching for Claude Code**

by [Yash Soni](https://github.com/yashsoni369), founder of
[Apex36 Technologies](https://apex36tech.com/?utm_source=cc-logins)

[![Release](https://img.shields.io/github/v/release/yashsoni369/cc-logins?style=flat-square&label=release)](https://github.com/yashsoni369/cc-logins/releases/latest)
[![CI](https://img.shields.io/github/actions/workflow/status/yashsoni369/cc-logins/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/yashsoni369/cc-logins/actions/workflows/ci.yml)
[![License](https://img.shields.io/github/license/yashsoni369/cc-logins?style=flat-square)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey?style=flat-square)](#install)
[![Built with Tauri](https://img.shields.io/badge/built%20with-Tauri%202-24c8db?style=flat-square)](https://v2.tauri.app/)

</div>

![The Dashboard: pooled runway across every account, a utilisation line per account over the last
seven days, and a timeline of when each account's 5-hour window
resets.](docs/screenshots/dashboard.png)

A small always-on-screen app for developers who hold more than one Claude subscription and run
Claude Code all day. It shows which account is active and how much 5-hour and 7-day quota each
account has left, and switches between them — one click, or automatically before a limit lands. It
lives in a notch on the right screen edge, with the tray icon as the fallback. Windows, macOS, and
Linux.

This project is young; expect rough edges, and see
[Before you install this](#before-you-install-this-what-it-does-with-your-tokens) for what it does
with your credentials.

## Before you install this: what it does with your tokens

This app reads `~/.claude/.credentials.json` — the same file Claude Code itself uses — refreshes
OAuth tokens when they're near expiry, polls Anthropic's usage endpoint to compute quota, and
writes that same credentials file when you switch accounts, so the *official* Claude Code binary
picks up the new identity on its next request.

What it does **not** do:

- It does not proxy, relay, or intercept model traffic. There is no server. Every inference
  request still goes straight from Claude Code to Anthropic, unmodified.
- It does not export tokens to a UI, a file you can copy elsewhere, or anywhere off your machine.
  There is no cloud sync.
- It never shows or sends token material anywhere other than Anthropic's own API endpoints and
  your own disk.
- It sends no telemetry and reports no usage. The only other host it can contact is GitHub, to
  ask whether a newer release exists. That request carries nothing but the current version.
  It runs once about half a minute after launch and then daily, and **Settings → Check for
  updates automatically** turns it off — the manual check in About keeps working either way.
  Nothing installs without you asking.

**One setting it adds to Claude Code.** With **Settings → Privacy & data → Skip Claude Code's "session
belongs to another account" prompt** on (the default), the app adds one entry,
`env.CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG = "1"`, to Claude Code's own `settings.json`
(`~/.claude/settings.json`, or the folder `CLAUDE_CONFIG_DIR` names). Since Claude Code 2.1.333 a running
session stops with that prompt when a switch changes the login; Claude Code 2.1.337 and later read the
entry and carry on instead, and it takes effect for sessions started after it is applied. The file is
edited in place, never written over: every other byte survives (key order, line endings, indent,
numbers, even repeated entries), a value you set yourself is never changed, and a file that isn't valid
JSON, or has a shape the app doesn't edit, is left alone and reported in Settings. Turning the setting off
removes only what the app added, which it records in its own data folder, and says so if it couldn't
finish. Claude Code takes no lock on its settings file, so a save of its own in the few milliseconds
between the app's last check and its replacement of the file could be overwritten; the app checks again
right before, and keeps the change you made if the file moved. **Continuing a session under another
account shares its conversation history with that account.**

This distinction matters because Anthropic's terms treat it as the line between what's allowed and
what isn't. They accept per-profile switching between real, individually-authenticated accounts
using the official client — refresh a token, hand it to the real binary, done. They ban relay
servers that pool tokens and impersonate the official client to multiple users or sessions at
once. Running several accounts you legitimately hold is not itself a violation; evading rate
limits through token sharing or relaying is. This app only ever does the former: it moves
credentials on your own machine, into the same binary you'd otherwise run by hand.

### The one request it makes with your token

Read the paragraph above alongside this one. In **February 2026** Anthropic updated its
documentation to say that OAuth tokens from Free, Pro and Max plans are for use with Claude Code
and claude.ai only, and deployed server-side blocking against third-party clients that route model
requests through them. That enforcement targets tools which *spend your subscription* — external
harnesses that send prompts using your login.

This app sends no prompts. It does make one API call with your token: a read of Anthropic's usage
endpoint, to know how much quota each account has left. That is the entire network surface, and
it is the reason the app can tell you anything at all.

Two things follow, and both are deliberate:

- It identifies itself honestly. The `User-Agent` is `cc-logins/<version>` — never Claude Code's.
  The usage endpoint is more generous to the first-party client, and presenting as one would be
  circumventing the blocking above, with the consequences landing on your account rather than on
  this project. The app lives inside the limit it is given instead.
- It stays well under that limit. Requests are paced to roughly twenty an hour against a measured
  cap of about thirty, the budget is remembered across restarts so relaunching cannot spend it
  twice, and a rate-limit response backs the app off rather than retrying into it.

**API-key accounts** (a Console key, billed from API credits) have no quota, so the app never
polls the usage endpoint with their key. It shows their spend in dollars instead, from one of two
places:

- By default, an estimate from Claude Code's own logs on your machine (model and token counts
  per reply, priced per model), counted only for the time that account was in use. Nothing is
  sent anywhere.
- If you choose to add an **Admin key** to that account, the app reads your organisation's
  `cost_report` with it every 30 minutes — the same daily figures the Console's billing page
  shows. That key is stored encrypted like your logins and used for nothing else. Anthropic has
  no public endpoint for the remaining credit balance, so you enter that yourself.

When every subscription is at its limit, auto-switch can fall back to an API-key account, and it
moves back as soon as a subscription resets. Hold the account out of auto-switch if you'd rather
it never spends credits on its own.

That's a description of what the app does, not a legal opinion — read Anthropic's terms yourself
if you're deciding whether multi-account use fits your situation. This project takes no position
beyond staying on the side of it described above.

## Install

Download from the [latest release](https://github.com/yashsoni369/cc-logins/releases/latest). These
links always point at the newest build:

| Platform | Download |
| --- | --- |
| Windows | [`CC-Logins-windows-x64-setup.exe`](https://github.com/yashsoni369/cc-logins/releases/latest/download/CC-Logins-windows-x64-setup.exe) |
| macOS (Apple Silicon and Intel) | [`CC-Logins-darwin-universal.dmg`](https://github.com/yashsoni369/cc-logins/releases/latest/download/CC-Logins-darwin-universal.dmg) — one universal build covers both |
| Linux | [`CC-Logins-linux-amd64.AppImage`](https://github.com/yashsoni369/cc-logins/releases/latest/download/CC-Logins-linux-amd64.AppImage) |
| Debian / Ubuntu | [`CC-Logins-linux-amd64.deb`](https://github.com/yashsoni369/cc-logins/releases/latest/download/CC-Logins-linux-amd64.deb) |

Windows installs per-user, so it never asks for administrator rights. On Linux the `.deb` pulls in
`libayatana-appindicator3-1` for the tray; the `.AppImage` needs `chmod +x` and nothing else.

Prefer to build it yourself? See [Building from source](#building-from-source).

### These builds are unsigned

They are **unsigned**, and you should know what that looks like before you download one:

- **Windows** shows "Windows protected your PC". Click **More info**, then **Run anyway**.
- **macOS** refuses to open it. Right-click the app → **Open**, or clear the quarantine flag:
  ```sh
  xattr -d com.apple.quarantine /Applications/CC\ Logins.app
  ```
  Prefer that over `xattr -cr`, which strips *every* extended attribute rather than just the
  download flag.

The reason is cost and eligibility, not evasion. Apple's certificate is an annual fee; Microsoft's
own [Azure Artifact Signing](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/code-signing-options)
is unavailable to individual developers outside the USA and Canada. The remaining route is the
[SignPath Foundation](https://signpath.org/), which signs open-source projects for free but requires
a project to have already shipped a release — so it became an option only with `0.1.0`.

Worth knowing either way: **signing would not make the warning disappear.** Since 2024 no
certificate grants immediate SmartScreen trust — [Microsoft removed that behaviour from EV
certificates](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation),
and reputation now accrues per file and per certificate through download volume. What signing buys
is that reputation carries across releases instead of resetting with every unsigned build.

### Verify what you downloaded

Every release ships `SHA256SUMS.txt`. With no signature on the binaries, this is the check that
tells you a download is the file the build actually produced:

```sh
# macOS / Linux — run in the directory you downloaded into
curl -LO https://github.com/yashsoni369/cc-logins/releases/latest/download/SHA256SUMS.txt
sha256sum --check --ignore-missing SHA256SUMS.txt      # shasum -a 256 -c on macOS
```

```powershell
# Windows — compare against the matching line in SHA256SUMS.txt
Get-FileHash .\CC-Logins-windows-x64-setup.exe -Algorithm SHA256
```

A checksum proves the file matches this release. It does not prove the release is trustworthy —
that rests on the source in this repository and on the
[build log](https://github.com/yashsoni369/cc-logins/actions/workflows/release.yml) for the tag,
which is public and shows exactly what produced each artifact. **You should verify what you're
running before trusting it with your tokens.** Building from source remains the strongest check.

## What makes this different from another account switcher

- **Local usage history and burn-rate charts.** Every reading is written to a local SQLite
  database, so you can see how fast an account is climbing toward its limit over days and weeks,
  not just its current percentage. Nothing else in this space tracks history at all — it's the
  main reason to run this instead of a one-shot CLI command.
- **WSL-aware.** On Windows, Claude Code running natively and Claude Code running inside a WSL
  distro keep completely separate logins. This app detects both and presents them as separate
  environments to switch between, rather than silently only seeing one.

## The notch

<!-- TODO(Yash): notch screenshot -->

A narrow dock on the right edge of your primary screen. It has three sizes:

- **Collapsed** — a column of small usage rings, one per account, with a dot on the active one. It
  shows up to five accounts as five rings. With more than five it shows four rings and "+N" for
  the rest, so it is never taller than five rows. Which accounts get a ring: accounts held out of
  auto-switch rotation are dropped first; then the active account is kept, then accounts at 90% or
  more, then 75% or more, then the rest by account number. If more accounts than rings are over
  90%, the active one and the lowest-numbered of them are kept, so not every
  high-usage account is guaranteed a ring. An account with no reading shows `··`, never 0.
- **Peek** — rest the pointer on it for a moment and it widens into a read-only glance: names, the
  binding usage figure and when it resets. Resting the pointer on it never switches accounts. While
  auto-switch has a switch armed, it opens by itself with the countdown and two buttons, **Switch
  now** (which does switch) and **Hold 1h**.
- **Expanded** — click it. It shows what the tray popover shows: the active account, the others as
  Switch rows, the Off / On / Hold 1h control and Refresh. **Esc**, the collapse button or clicking
  elsewhere folds it back to collapsed; it never hides itself.

A grip along the bottom edge drags it up and down (it stays on the right edge, inside the work
area); with the grip focused, the arrow keys, Page Up/Down, Home and End move it. The position is
saved as a fraction of the distance it can travel along the edge, so it stays on screen if the
resolution changes; if it can't be placed on the primary screen it goes back to the centre. On Linux the notch is a plain
opaque rectangle rather than a curved, transparent one.

### Menu, and how to quit

Right-click the notch, or use the **⋯** button in the expanded view, for **Open CC Logins**,
**Settings**, **Hide notch** and **Quit**. You can also quit from **Settings → About → Quit CC
Logins** or from the Ctrl/Cmd+K command palette. Closing the main window does not quit the app.

### The tray icon while the notch is on

The tray icon (the menu-bar icon on macOS) is hidden **only** when the notch is switched on in
Settings, supported on your system, confirmed to be on screen, and its page has reported that it is
ready (if that takes more than about five seconds, the tray icon stays). The notch's page keeps
reporting that every 10 seconds; if it goes quiet for 90 seconds the tray icon comes back. Showing
the notch again after it was hidden for a while does not count as a sign of life: if its last report is
90 seconds old or more, the tray icon stays until the page reports again (a page that is alive does so
at once; one that stays silent is hidden again after five seconds). In every other case the tray icon stays or comes back, and the popover works as it always did:

- **Settings → Display → Show the notch** is off, or you chose **Hide notch** from the menu. Turning
  it back on is done only in Settings — there is no tray item for it.
- **Linux on a Wayland session**: there is no notch; the tray is used. (On X11 the notch is used.)
- **The notch couldn't be shown, or isn't visible** (for example after a monitor change): the app
  re-checks about every 30 seconds, and after two failed checks in a row hides the notch and brings
  the tray icon back. Settings says "Couldn't show the notch; using the tray icon."

While the notch is showing on macOS, the Dock icon is shown only while the main window is open; in
every other case it is shown as before.

### If you can't find it

- **Start CC Logins again.** The running copy opens its main window; **Settings → Display → Show
  the notch** turns the notch off (the tray comes back) or on again.
- **Last resort**, if the app won't show a window at all: quit it, open `settings.json` in the
  settings folder (see [Where your data lives](#where-your-data-lives)), set `"notchEnabled": false`,
  and start the app again. The tray icon is back.

There is no global keyboard shortcut for the notch, so keyboard-only use goes through the main
window (Ctrl/Cmd+K, or the Settings and Home screens).

## Screenshots

Account names and organisations are masked in these — the app itself masks addresses on screen for
the same reason, since people screenshot it.

![The tray popover: the active account's 5-hour and 7-day bars, every other account with its
utilisation and reset countdown, and a switch one click
away.](docs/screenshots/tray.png)

When the notch is off or can't be shown, the popover is the surface — one glance from the corner of
the eye, one click to move. The window is for when you want detail. With the notch on, the notch
shows the same thing (see [The notch](#the-notch)).

<details>
<summary><b>More screenshots</b> — accounts, per-account history, settings</summary>

### Accounts

Every login in one table: 5-hour and 7-day utilisation, when each window resets, and a switch
button on the ones that are not current. The `E` badge marks an enterprise account, which is
limited by a monthly spend cap instead of rate-limit windows.

![The Accounts screen listing four logins with utilisation bars, reset countdowns and switch
buttons.](docs/screenshots/accounts.png)

Any row expands in place for the exact reset instants, the organisation it belongs to, and
per-model weekly windows.

![An expanded account row showing organisation, 5-hour and 7-day reset times, when it was last
measured, and per-model weekly windows.](docs/screenshots/accounts-expanded.png)

### Per-account history

Opening an account on the Dashboard plots its 5-hour and 7-day windows apart, rather than
collapsing both into one daily average — quota is spent in 5-hour windows, so an average hides
every spike.

![An account opened on the Dashboard, showing the 5-hour and 7-day windows charted separately and
a daily min/max range.](docs/screenshots/account-detail.png)

### Settings

Everything auto-switch does, adjustable — threshold, strategy, and how long a warning runs before
it fires. Auto-switch is off until you turn it on.

![The Settings screen with theme, time format, usage-check cadence, auto-switch threshold,
strategy and grace period.](docs/screenshots/settings.png)

</details>

## Safe defaults

- **Auto-switch is off by default.** The app will show you how close an account is to its limit,
  but it will not move your credentials until you turn auto-switch on yourself. Software that
  starts relocating auth tokens before being asked isn't trustworthy, so the default is to do
  nothing.
- **A 60-second grace period before an armed automatic switch fires.** When auto-switch is on and
  a threshold is crossed, the backend publishes the chosen target and exact deadline. The popover
  and the notch render that authoritative countdown rather than trying to recreate the decision from quota
  percentages. **Hold 1h** is persisted, so it remains paused across popover or notch closes and app
  restarts. Silently swapping credentials out from under a task in progress is worse than the rate
  limit it's trying to avoid.
- **A stopped WSL distro is never woken by a background poll.** Touching a WSL distro's files over
  the `\\wsl$` path silently boots its VM, even for something as innocuous as checking whether a
  file exists. This app only ever calls `wsl.exe`'s list commands from its polling loop, which are
  confirmed not to start anything; when a distro is asleep, its last-known numbers are shown with a
  staleness label instead, and waking it up to get a fresh reading is an explicit, user-initiated
  action.

## How often it checks usage

Anthropic's usage endpoint allows only about 30 reads per hour per account, so the polling cadence
is fixed rather than configurable: roughly every 5 minutes, tightening automatically as an account
approaches its limit and backing off after a rate limit. A **Refresh** button on the Accounts
screen, in the tray popover and in the expanded notch fetches on demand, itself rate-limited so it can't outpace the
background poller.

## Troubleshooting

### "Claude Code isn't installed" even though it is

When you launch the app from the Dock or Finder on macOS, it inherits a minimal `PATH`
(`/usr/bin:/bin:/usr/sbin:/sbin`) that does not include directories added by your shell's startup
files. The official Claude Code installer places the `claude` binary at `~/.local/bin/claude`, which
is only on `PATH` because your shell rc adds it — the app cannot see it when started graphically.

The app now falls back to the documented install locations when `PATH` comes up empty —
`~/.local/bin` (the native installer), `~/.claude/local` (the legacy local install), the common
npm/pnpm/bun/volta global bins, and `/opt/homebrew/bin` or `/usr/local/bin` for a Homebrew cask.

If your `claude` lives somewhere else entirely, set its full path under **Settings → Claude
binary** — the field validates the path as soon as you commit it and shows which binary the app
resolved. (`~` is expanded, so `~/.local/bin/claude` works as typed.)

The **`CC_LOGINS_CLAUDE_BIN`** environment variable does the same thing per launch and takes
precedence over the setting — useful for scripts and debugging. For an app launched from a
terminal, an ordinary `export CC_LOGINS_CLAUDE_BIN=...` is enough; for Dock/Finder launches the
variable is only visible via `launchctl setenv`, which lasts until logout — which is exactly why
the Settings field exists.

The same gap affects Linux, where a `.desktop` launch does not source your shell startup files
either; the fallback, the Settings field, and the environment variable work identically there.

## Where your data lives

| What | Location |
|---|---|
| Account vault | `%APPDATA%\cc-logins\accounts` (Windows) · `~/Library/Application Support/cc-logins/accounts` (macOS) · `~/.local/share/cc-logins/accounts` (Linux) |
| Settings and usage history | the same `cc-logins` directory |
| Log file | `%APPDATA%\cc-logins\app.log` · `~/Library/Application Support/cc-logins/app.log` · `~/.local/share/cc-logins/app.log` |
| Record of what the app added to Claude Code's `settings.json` | `account-dialog.json` in the same `cc-logins` directory |

Switches are journaled across the active credential, global config, and account sequence. If the
process terminates between those writes, startup restores a noncommitted switch or verifies a
committed one before switching is enabled again. See
[transaction recovery](docs/TRANSACTION_RECOVERY.md).

### How credentials are stored

Accounts live in this app's own data directory. Each stored credential carries a
self-describing envelope recording what protection was actually applied:

```json
{"v":1,"scheme":"dpapi"|"keychain"|"plain","data":"..."}
```

| Platform | Scheme | What it means |
|---|---|---|
| Windows | `dpapi` | Encrypted with DPAPI, per-user. Copying the file to another machine or user account yields nothing useful. |
| macOS | `keychain` | Stored in the system Keychain under this app's own service name. |
| Linux | `plain` | **Not encrypted.** A `0600` file, readable by your user account. |

Linux is a genuine gap and the envelope says so rather than implying otherwise — reading a stored
credential tells you exactly how well it was protected. A decryption failure never deletes or
rewrites the stored file; it reports an error and leaves the bytes alone, because re-logging in is
recoverable and a wiped vault is not.

## Building from source

Prerequisites:

- [Rust](https://rustup.rs/), a recent stable toolchain (1.81 or newer)
- [Node.js](https://nodejs.org/), a recent LTS (Vite 7 needs 20.19+ or 22.12+)
- [pnpm](https://pnpm.io/) (this repo pins `pnpm@10.14.0` via `packageManager`)
- Platform build tools for Tauri:
  - **Windows**: [MSVC Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/)
  - **macOS**: Xcode Command Line Tools (`xcode-select --install`)
  - **Linux**: `webkit2gtk` and friends — see
    [Tauri's Linux prerequisites](https://v2.tauri.app/start/prerequisites/)

Then:

```sh
pnpm install
pnpm tauri dev      # run it locally
pnpm tauri build    # produce an installer for your platform
```

## Contributing

Bug reports and PRs are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md), and please open an issue
before starting anything large. Security issues go through a
[private advisory](https://github.com/yashsoni369/cc-logins/security/advisories/new), never a
public issue; see [SECURITY.md](SECURITY.md).

## Made by

Built and maintained by [Yash Soni](https://github.com/yashsoni369), founder
of [Apex36 Technologies](https://apex36tech.com/?utm_source=cc-logins). This is an independent
project and is not affiliated with, endorsed by, or supported by Anthropic.

## License

MIT — see [LICENSE](LICENSE). Portions are adapted from third-party code by Onur Cetinkol under
the MIT License; the required notice is in [NOTICE](NOTICE), which the installers also carry.
