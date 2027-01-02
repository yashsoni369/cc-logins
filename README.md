<div align="center">

<img src="src-tauri/icons/128x128.png" alt="" width="96" height="96" />

# CC Logins

**See what's left on every Claude account, and switch in time**

by [Yash Soni](https://github.com/yashsoni369), founder of
[Apex36 Technologies](https://apex36tech.com/?utm_source=cc-logins)

[![Release](https://img.shields.io/github/v/release/yashsoni369/cc-logins?style=flat-square&label=release)](https://github.com/yashsoni369/cc-logins/releases/latest)
[![CI](https://img.shields.io/github/actions/workflow/status/yashsoni369/cc-logins/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/yashsoni369/cc-logins/actions/workflows/ci.yml)
[![License](https://img.shields.io/github/license/yashsoni369/cc-logins?style=flat-square)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey?style=flat-square)](#install)
[![Built with Tauri](https://img.shields.io/badge/built%20with-Tauri%202-24c8db?style=flat-square)](https://v2.tauri.app/)

</div>

https://github.com/user-attachments/assets/cff84c9e-5702-4150-b74b-2ffe62234a3d

A small app for people who have more than one Claude account and use Claude Code all day. It shows
which account is in use, how much of each limit is left and exactly when it resets. Switch with one
click, or let it switch for you before a limit is reached. You can also give a folder
its own account.

**[Download for Windows, macOS or Linux](#install)** · [What it does](#what-it-does) ·
[What it does with your tokens](#before-you-install-this-what-it-does-with-your-tokens) ·
[Screens](#screens)

This project is young; expect rough edges, and see
[Before you install this](#before-you-install-this-what-it-does-with-your-tokens) for what it does
with your credentials.

## What it does

![Home on a Mac in dark mode: how long you are covered, the account in use with a small graph for its 5h
and 7d limits, the other accounts with a Switch button, and the widget on the right edge of the
screen.](docs/screenshots/desktop-dark.png)

**See what's left**

- Every account in one place, in the same short lines everywhere: **5h** (the 5-hour limit), **7d** (the
  weekly limit) and **Fable** if your plan has it, each with the percent used and when it resets.
- How long you are covered, and which account carries you when.
- A small widget on the right edge of the screen, or an icon near the clock.

**Switch in time**

- One click on any account. Chats that are already open can carry on after a switch.
- Auto-switch, off until you turn it on: you pick the percent, which account comes next and how long
  it warns you first. **Stay for 1 hour** stops a switch you don't want.
- Pause an account and auto-switch leaves it alone.

**Give a folder its own account**

- Every folder you use Claude Code in is found by itself, with its open chats and when it was last used.
- Link a folder, and `claude` typed in a terminal there uses that account, in its subfolders and git
  worktrees too.

**Know where it goes**

- Usage for each account over 24 hours, 7 days, 30 days or everything recorded, kept on your computer.
- The times of day you use Claude most, and two accounts side by side.
- API-key accounts in dollars, with what is left of the budget you set.

**Fits in quietly**

- Import the account Claude Code is already signed in to, sign in to another, or add a key or token.
- Light and dark, search with Ctrl/Cmd+K, and a check for new versions you can turn off.
- No telemetry and no server of ours. Free and open source, MIT.

| | |
| --- | --- |
| ![The widget opened over a terminal, with every account and its Switch button.](docs/screenshots/desktop-widget.png) | ![Folders: ten folders, each linked to its own account.](docs/screenshots/folders.png) |
| **The widget**, open over your work | **Folders**, each with its own account |
| ![Usage: one line per account for the last 7 days, and a grid of the busiest times of day.](docs/screenshots/usage.png) | ![Settings: "When Studio reaches 90%, switch to your least used account, with a 1-minute warning."](docs/screenshots/settings.png) |
| **Usage**, account by account | **Auto-switch**, in one sentence |

Every name and number in these pictures and in the video is made up.

## Before you install this: what it does with your tokens

This app reads `~/.claude/.credentials.json` — the same file Claude Code itself uses — renews
sign-ins before they run out, asks Anthropic how much of each limit is used, and writes that same credentials file when you switch accounts, so the *official* Claude Code binary
picks up the new identity on its next request.

What it does **not** do:

- It does not proxy, relay, or intercept model traffic. There is no server. Every request Claude
  Code makes still goes straight from Claude Code to Anthropic, unmodified.
- It does not export tokens to a UI, a file you can copy elsewhere, or anywhere off your machine.
  There is no cloud sync.
- It never shows or sends token material anywhere other than Anthropic's own API endpoints and
  your own disk.
- It sends no telemetry and reports no usage. The only other host it can contact is GitHub, to
  ask whether a newer release exists. That request carries nothing but the current version.
  It runs once about half a minute after launch and then daily, and **Settings → This computer → Look
  for updates** turns it off — the manual check in About keeps working either way.
  Nothing installs without you asking.

**One setting it adds to Claude Code.** With **Settings → This computer → Keep open chats going
after a switch** on (the default), the app adds one entry,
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

Anthropic has not approved this app. Its
[legal page](https://code.claude.com/docs/en/legal-and-compliance) says developers "may not
collect, store, or intermediate Claude.ai credentials or session tokens". This app does store your
sign-ins, on your own machine, and moves them into the same binary you'd otherwise run by hand. It
runs no relay server and doesn't share your tokens with anyone else.

### What it asks Anthropic with your sign-in

Read the paragraph above alongside this one. In **February 2026** Anthropic updated its
documentation to say that OAuth tokens from Free, Pro and Max plans are for use with Claude Code
and claude.ai only, and deployed server-side blocking against third-party clients that route model
requests through them. That enforcement targets tools which *spend your subscription*: external
harnesses that send prompts using your login.

This app never sends your work anywhere. These are all the calls it makes to Anthropic:

- **How much is used**, from the usage endpoint, for every account you signed in to normally.
- **Renewing a sign-in**, and reading which account a sign-in belongs to.
- **A one-word test message, for token accounts only.** The usage endpoint refuses accounts added
  with a token from `claude setup-token`. For those, each check sends the word "hi" to the
  smallest Claude model, asks for a single token back, and reads the limits from the reply's
  headers. It uses a tiny part of that account's allowance, and it **is** a model request made
  with your token, written the way Claude Code writes one. If you don't want that, sign in to the
  account normally instead of adding a token.

Two things follow, and both are deliberate:

- The `User-Agent` on every call is `cc-logins/<version>`, never Claude Code's. The usage endpoint
  is more generous to the first-party client; the app lives inside the limit it is given instead.
- It stays well under that limit. Requests are paced to roughly twenty an hour against a measured
  cap of about thirty, the budget is remembered across restarts so relaunching cannot spend it
  twice, and a rate-limit response backs the app off rather than retrying into it.

**API-key accounts** (a Console key, billed from API credits) have no plan limits, so the app never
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
moves back as soon as a subscription resets. Pause the account if you'd rather it never spends
credits on its own.

That's a description of what the app does, not a legal opinion — read Anthropic's terms yourself
if you're deciding whether multi-account use fits your situation.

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
`libayatana-appindicator3-1` for the icon near the clock; the `.AppImage` needs `chmod +x` and nothing else.

Prefer to build it yourself? See [Building from source](#building-from-source).

### These builds are unsigned

They are **unsigned**, and you should know what that looks like before you download one:

- **Windows** shows "Windows protected your PC". Click **More info**, then **Run anyway**.
- **macOS** says "CC Logins" Not Opened, "Apple could not verify". You allow it once, and updates inside the
  app don't ask again:
  1. Click **Done**, not **Move to Bin**.
  2. Drag CC Logins into **Applications** and open it there. Click **Done** again.
  3. Open **System Settings → Privacy & Security**, scroll down to **Security** and click **Open Anyway**.
     The button is there for about an hour after you tried to open the app.
  4. Enter your Mac password.

  Right-click → **Open** only works up to macOS 14.

  **Or install it from Terminal, without that message.** It is the same app. macOS only stops files a browser
  has marked as downloaded, and Terminal doesn't mark them. If CC Logins is already in Applications, move it to
  the Bin first.
  ```sh
  curl -fsSL https://github.com/yashsoni369/cc-logins/releases/latest/download/CC-Logins-darwin-universal.app.tar.gz | tar -xzf - -C /Applications
  ```

The reason is cost and eligibility, not evasion. Apple's certificate is an annual fee; Microsoft's
own [Azure Artifact Signing](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/code-signing-options)
is unavailable to individual developers outside the USA and Canada. The remaining route is the
[SignPath Foundation](https://signpath.org/), which signs open-source projects for free but requires
a project to have already shipped a release — so it became an option only with `0.1.0`.

On Windows, **signing would not make the warning disappear.** Since 2024 no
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
  not just its current percentage. It's the main reason to run this instead of a one-shot CLI
  command.
- **Sign-ins that last.** A sign-in is renewed before it runs out, and the renewed one is saved
  before anything else happens. The sign-in handling follows
  [claude-swap](https://github.com/realiti4/claude-swap), rewritten in Rust.
- **WSL-aware.** On Windows, Claude Code running natively and Claude Code running inside a WSL
  distro keep completely separate logins. This app finds both and lists them under
  Settings → Advanced, rather than silently only seeing one.

## The widget

![The widget closed, with a ring and a line for each limit of the account in use, and open, as a list of
every account with a Switch button.](docs/screenshots/widget.png)

A small tab on the right edge of your main screen:

- **Closed**, it shows the account in use: one ring and one line for each limit it has. **5h** is the
  5-hour limit, **7d** the weekly one, and **Fable** is there if your plan has it.
- **Open**, it is one plain list of your accounts, with a bar for each limit, when it resets and a **Switch**
  button. Point at the rings, or click anywhere on the tab. It closes by itself 2 seconds after the pointer leaves, or at once
  with **Esc** or a click elsewhere. Pointing at it never switches anything.
- When auto-switch is about to move, it opens by itself with a countdown and a **Switch now** button.
- **⋯** has the rest: check the numbers now, open the app, settings, hide the widget and quit.

Prefer what is left? **Settings → On your screen → Show me** flips every number.

Drag the short line at the bottom to move the widget up or down; with the keyboard, use the arrow
keys, Page Up/Down, Home and End. On Linux it is a plain square panel rather than a curved one.

Right-click the widget for **Open CC Logins**, **Settings**, **Use the icon near the clock** and
**Quit**. You can also quit from **Settings → About → Quit CC Logins** or from Search
(Ctrl/Cmd+K). Closing the main window does not quit the app.

### The icon near the clock

![The panel behind the icon near the clock, with the same accounts and Switch
buttons.](docs/screenshots/popover.png)

Turn off **Settings → On your screen → Widget on the screen edge** and CC Logins becomes an icon near
the clock (in the menu bar on macOS). The icon is a small version of the rings: the outer one is the
5-hour limit, the inner one the weekly limit. It turns amber, then red, as a limit gets close, and a dot
appears in the middle. Click it for the same panel.

While the widget is showing, the icon is hidden. It comes back by itself when the widget can't be
shown:

- **Linux on a Wayland session** has no widget, so the icon is used. (On X11 the widget is used.)
- **The widget isn't visible**, for example after a monitor change. The app checks about every 30
  seconds, and after two failed checks in a row it goes back to the icon.
- **The widget's page stops answering** for 90 seconds, or takes more than about five seconds to
  start.

On macOS, while the widget is showing, the Dock icon is shown only while the main window is open.

### If you can't find it

- **Start CC Logins again.** The running copy opens its main window, where **Settings → On your
  screen** turns the widget on or off.
- **Last resort**, if the app won't show a window at all: quit it, open `settings.json` in the
  settings folder (see [Where your data lives](#where-your-data-lives)), set `"notchEnabled": false`,
  and start the app again. The icon near the clock is back.

There is no global keyboard shortcut for the widget, so keyboard-only use goes through the main
window.

## Screens

Every name and number in these pictures is made up.

### Home

![Home: how long you are covered, two small graphs for the account in use, and the other accounts with
what is used and when it resets.](docs/screenshots/home.png)

The line at the top says how long you are covered. The strip below
shows which account carries you when. The big card is the account in use,
with a small graph for each limit: how it went since the last reset, and whether it will last until the
next one. The others are next to it, each with what is used, the reset time and a **Switch** button.

### Folders

Every folder you use Claude Code in, found automatically, with its open chats, its chats in the last
7 days and when it was last used. Git worktrees count as their main folder. To find them the app reads
four things Claude Code keeps on this computer: its chat files (only up to the line that names the
folder), its list of known folders in `~/.claude.json`, its prompt history (only the folder and time of each
prompt), and its list of running sessions. None of it leaves your computer, and the app keeps no list of its
own. The page looks again every 15 seconds while it is open. Folders at network addresses (`\\server\…`) and inside WSL are not listed.

You can **link a folder to one account**: pick the account next to the folder, and `claude` uses it there, in
its subfolders and in its git worktrees. Chats that are already open change with their next message, as they do
when you switch. Every other folder follows the account in use. What it does on your computer:

- The account's sign-in moves out of the app's account vault into a Claude folder of its own, so it is
  never in two places. While a chat is open on it only Claude Code renews it; otherwise the app does, so its
  usage stays up to date. Switching and auto-switch leave that account alone.
- Your settings, skills, commands, plugins, workflows and chats are shared with it, and MCP servers you add later
  are handed on. Servers that need a sign-in ask once more for each linked account.
- Each folder you start a chat in gets a pointer in the app's own folder, and linking moves the pointer. Your
  project folders, your `Path` and your `claude` stay as they are.
- Chats are started with two options, so Claude doesn't ask before it reads its own long outputs or saves its own
  memory: a read rule for that project's folder in `~/.claude/projects`, and where its memory is. If you pass
  `--settings` yourself, yours are kept and win.
- On Windows a small program, `claude.com`, goes beside your `claude.exe`, where Windows finds it first. It works
  in PowerShell, Command Prompt and Git Bash. If Claude Code was installed with npm, only Command Prompt finds it.
- On Mac and Linux, one line is added at the end of your shell's start file (`.zshrc`, `.bashrc` or
  `.bash_profile`). It works in zsh and bash.
- One link is added to your Claude folder: `~/.claude/.claude.json`, which leads to `~/.claude.json`. Windows asks
  for permission unless Developer Mode is on; the same Yes links your settings files.
- The Windows uninstaller takes all of it away again. On Mac and Linux, use **Settings → Advanced → Undo folder
  linking** before you delete the app.

Some chats can't follow a link. The Folders page says so next to the folder, with the reason and what to do:

- Chats opened before the first link. Close them and run `claude --continue` once, in a new terminal.
- On Mac and Linux, new chats in a terminal that was open before the first link. A terminal reads links only when it
  opens, so these use the account in use, and Claude Code's status line shows that account. Open a new terminal.
- Apps that start their own Claude Code, such as the VS Code panel and Claude Desktop. In Orca on Windows you can
  give it our program as the command for Claude; the page has the line to copy.
- Background agents finish on the account they started with. `claude agents` lists them per account.
- WSL.

A link has no effect where Claude Code uses an API key or its own `CLAUDE_CONFIG_DIR`, so the page doesn't offer one
there. It looks only at the names of settings to find out, never at a key.

**Unlink** moves the sign-in back once the chats using it are closed. If you use another account switcher
too, don't let it hold a linked account: a sign-in works in one place only.

![Folders: ten folders linked to their own accounts, with their open chats, chats in the last 7 days and
when each was last used.](docs/screenshots/folders.png)

### Usage

How much each account was used over 24 hours, 7 days, 30 days or everything recorded, and the
times of day you use Claude most.

![Usage: one line per account for the last 7 days, and a grid of the busiest times of
day.](docs/screenshots/usage.png)

Click an account to see each of its limits on its own line, or beside another account.

![One account in detail, with its 5h, 7d and Fable lines, compared with a second
account.](docs/screenshots/compare.png)

### Settings

Auto-switch is one sentence you can change: at what percent used to switch, which account to pick,
and how long to warn you first.

![Settings: "When Studio reaches 90%, switch to your least used account, with a 1-minute
warning."](docs/screenshots/settings.png)

## Safe defaults

- **Auto-switch is off by default.** The app will show you how close an account is to its limit,
  but it will not move your credentials until you turn auto-switch on yourself. Software that
  starts relocating auth tokens before being asked isn't trustworthy, so the default is to do
  nothing.
- **A one-minute warning before an automatic switch.** When the account in use passes the percent you
  set, the widget, the panel and Home show a countdown with the account it will move to. **Stay for 1
  hour** stops it, and that choice survives closing the app. You can change the warning to 5 minutes or
  none. Swapping accounts in the middle of a task without asking is worse than the limit it's trying
  to avoid.
- **A stopped WSL distro is never woken by a background poll.** Touching a WSL distro's files over
  the `\\wsl$` path silently boots its VM, even for something as innocuous as checking whether a
  file exists. This app only ever calls `wsl.exe`'s list commands from its polling loop, which are
  confirmed not to start anything; when a distro is asleep, its last-known numbers are shown with a
  staleness label instead, and waking it up to get a fresh reading is an explicit, user-initiated
  action.

## How often it checks usage

Anthropic's usage endpoint allows only about 30 reads per hour per account, so how often
the app checks is fixed: about every 5 minutes, sooner when an account is nearly empty, and less often
after Claude refuses a check. The refresh button on Home and **Check the numbers now** in the ⋯ menu check at once, within the
same limit. When a check is refused, the last numbers stay on screen with their age.

## Troubleshooting

### "Claude Code isn't installed" even though it is

When you launch the app from the Dock or Finder on macOS, it inherits a minimal `PATH`
(`/usr/bin:/bin:/usr/sbin:/sbin`) that does not include directories added by your shell's startup
files. The official Claude Code installer places the `claude` binary at `~/.local/bin/claude`, which
is only on `PATH` because your shell rc adds it — the app cannot see it when started graphically.

The app now falls back to the documented install locations when `PATH` comes up empty —
`~/.local/bin` (the native installer), `~/.claude/local` (the legacy local install), the common
npm/pnpm/bun/volta global bins, and `/opt/homebrew/bin` or `/usr/local/bin` for a Homebrew cask.

If your `claude` lives somewhere else entirely, set its full path under **Settings →
Advanced → Where Claude Code is** — the field validates the path as soon as you commit it and shows which binary the app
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
