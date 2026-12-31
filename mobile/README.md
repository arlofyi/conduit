# Conduit mobile (iPhone and Android)

A React Native (Expo) app for the Conduit mobile companion: a **per-agent chat UI
with inline status actions**, instead of mirroring the desktop terminal. See the
design in
[`docs/superpowers/specs/2026-06-30-conduit-mobile-chat-companion-design.md`](../docs/superpowers/specs/2026-06-30-conduit-mobile-chat-companion-design.md).

## What it does

<p align="center">
  <img src="../docs/screenshots/mobile-sessions.jpg" width="230" alt="Sessions tab with a 'While you were away' summary and sessions across projects">
  <img src="../docs/screenshots/mobile-session-sheet.jpg" width="230" alt="A session's sheet: project, agent, context, files, model, effort, rename and keep running">
  <img src="../docs/screenshots/mobile-chats.jpg" width="230" alt="The Chats tab (general chat) with the new-chat agent picker">
</p>
<p align="center">
  <img src="../docs/screenshots/mobile-chat-settings.jpg" width="230" alt="General chat settings: attached projects, agent, model, effort, deep research and MCP servers">
  <img src="../docs/screenshots/mobile-apps.jpg" width="230" alt="The Apps tab listing the computer's local web apps to mirror">
  <img src="../docs/screenshots/mobile-settings.jpg" width="230" alt="Settings: plan usage per account as rings, and the notification switches">
</p>


The app is the phone half of Conduit's mobile bridge (`src-tauri/src/bridge.rs`). It opens on
**Connect** until a computer is chosen, then shows four tabs:

- **Sessions**: every session, grouped by project and filtered by profile, with anything
  waiting on you pinned on top. Long-press to select several, then Stop or Delete. "+"
  starts a new Claude or Antigravity session, on the agent account you pick (an account whose
  usage is spent is marked, and a spent default is passed over for one that can work). A
  session's sheet moves it to another account; a Claude conversation comes with it. Opening one attaches to it: the transcript
  renders as a chat, new turns stream in, and what you write is delivered to the agent (see
  **Sending** below). Hold a message to copy it, or to select a part of it on a page of its own.
- **Chats**: the computer's general (root) chat. Ask across your projects without a coding
  session, on Claude or Antigravity, with the chat's model, effort, deep research, MCP
  servers and attached profiles/projects set from its settings.
- **Apps** (Android): your computer's `localhost` web apps, opened on the phone at the same
  `http://localhost:<port>` (port mirroring).
- **Settings**: connection, notifications, plan usage per account, theme.

**The session sheet** (the header's tune button) holds every session action: interrupt,
model and effort, rename, keep running, auto-approve (Antigravity), slash commands and
skills, Compact/Clear, the session's files, and Start, Restart, Stop and Delete session.
Rows that send something to the computer are off, with the reason, while not connected.
**Files** browses the session's
folder: read (Markdown rendered), view images, edit and save text files (a file changed on
the computer since you opened it is never overwritten), and save any file to the phone.

**Sending.** Send writes the message (and copies its files) to the phone's outbox before the box
is cleared, so nothing depends on the link holding at that moment. On every connection the
phone first asks which of its messages the computer already has, and sends only the others, each
under the id it was given when you pressed Send; the computer answers a second copy of an id
with its state and does nothing else. The line under a message says where it is, and its buttons
are what can still be done. Rules: `src/logic/outbox.ts` (what a message is and says),
`outboxSync.ts` (the link), `outboxStore.ts` (the files, in `conduit-outbox/`). A computer too
old to answer gets a message once, when you press Send, and nothing by itself.

**Offline.** The sessions list, opened chats and general chats are saved on the phone
(`src/logic/offlineCache.ts`, bounded, never private sessions) and shown read-only while the
computer is unreachable. Coming back to the app reconnects at once, and Sessions shows a one-time
"Since 2:05 PM: ..." summary of what changed. The copy is never part of a phone backup: on iOS it
lives in the cache folder (the document folder goes to iCloud, and expo-file-system cannot exclude
a file from that), so iOS may clear it when storage runs low; on Android it lives in the app's
files folder, which stays out of Auto Backup only because expo-secure-store's backup rules include
nothing but its own preferences (`src/data/offlineFs.ts` says so too). Writes are spaced out: the
chat on screen is saved when it closes, when its turn ends, on background or disconnect (and at
least every minute), the lists at most every 5 minutes outside those.

**Answering from the phone.** When a session asks a question (AskUserQuestion) or needs
permission to run a tool (Claude, or Antigravity's "Run this command?"), the computer pushes
it to every connected phone at once: a banner, a "Needs you" row, and a live card in the chat
(numbered options, multi-select, "Something else…"; Allow / Deny for a permission). The first
answer anywhere wins and every other screen clears the card and says where it went ("Answered
on your computer", "Moved to the terminal", "Handled in the terminal"). A private session
never shows its question on the phone. A Deny after the terminal already said Yes cannot stop
the tool, and the card says so. Logic: `src/logic/pending.ts` (tested); cards:
`src/components/PendingCards.tsx`.

**Notifications.** In the foreground the app shows in-app banners (with a short buzz). On Android a light
foreground service (`modules/bg-watch`) keeps one connection open while the app is in the
background or the screen is off, and posts system notifications when a session needs you,
finishes (the computer says when its turn is really over), fails or is stopped, when a general chat replies, and optionally
when the computer has been unreachable for 10 minutes. Its rules are a Kotlin port of
`src/logic/watch.ts`; change one, change the other (both have tests). While that service
is connected it counts as a phone, so questions wait for an answer from the phone rather
than falling straight back to the terminal; turn the question/permission notifications off
to stop that. iOS has in-app banners only (no push service yet).

Two ways to reach a computer:

- **Tailscale (a real phone).** The phone and the computer must be on the same tailnet with mobile
  access turned on in the computer's Settings → Mobile. The bridge listens on the computer's Tailscale
  address only while that switch is on and never on the LAN or the open internet. A paired
  phone holds a device token in the iOS Keychain or Android Keystore; revoking it on the
  computer makes the phone forget that computer.
- **Loopback (the Simulator, dev builds only).** "Find Conduit on this Mac" probes
  `127.0.0.1:8455–8474` and LISTS every Conduit that will take the app without a token: a
  debug desktop build started with `CONDUIT_BRIDGE_TRUST_LOOPBACK=1`. The installed Conduit
  wants a token the Simulator cannot read, and is left out of the list.

Verified end to end in the iOS Simulator against an isolated dev build (2026-10-30): connect,
chat list, history, send, reply, Stop; and over the tailnet address with a device token:
answering a question, Allow and Deny, Esc / "No" in the terminal clearing the phone's card,
hand-off when the app is backgrounded or frozen, and a private session's question staying
on the computer. Verified on a real Android phone (vivo, Android 16) over Tailscale
(2026-10-31 to 11-01): pairing, chats, answering, files, general chat, port mirroring and
background notifications. **Not yet verified:** a real iPhone over the tailnet hop, App Transport Security on a device (the `ts.net` exception plus
`NSAllowsLocalNetworking` in `app.json`), and the QR camera scan.

**Diagnostics (local only).** `src/logic/diagLog.ts` (pure: redaction, line format, rotation,
counters) + `src/data/diagnostics.ts` (expo-file-system backend; global `ErrorUtils` handler and
Hermes rejection tracker, both chaining the previous handler) + `components/ErrorBoundary.tsx`
(outermost, uses no provider) + Settings → Diagnostics (`DiagnosticsCard.tsx`). Logs live in the
CACHE folder, `conduit-logs/` (`app.log` 1 MB x3, `counters.json`; on Android also `native.log`
from `modules/bg-watch` `NativeLog`, shared with port-mirror), because iCloud and Android Auto
Backup skip it. Nothing is sent anywhere; Share log is the only way out. Log event kinds and error
messages only, never a token, secret, prompt, chat text or file contents; `redact` is a second
line of defence. Its rules exist twice (`diagLog.ts`, `NativeLogRules.kt`), pinned by both test
suites. Diagnostics code must never throw.

## Run it

> **Not via App Store Expo Go.** SDK 56 isn't shipped to the store Expo Go, so use a
> **development build** (needs Xcode).

**iOS Simulator:**
```bash
cd mobile
npx expo prebuild --platform ios --clean   # regenerates ios/ (gitignored, never commit it)
npx expo run:ios --device "iPhone 17 Pro"
```

To try it against a desktop without touching your real sessions, run the desktop as an
isolated dev build (see the repo's CLAUDE.md) and pick **its** port in the scan list:
```bash
CONDUIT_DATA_DIR_NAME=ConduitTauri-dev CONDUIT_BRIDGE_TRUST_LOOPBACK=1 pnpm tauri dev   # from the repo root
```
`CONDUIT_BRIDGE_TRUST_LOOPBACK=1` lets the Simulator connect over loopback with no token. It
works in debug builds only. The dev build prints `conduit: mobile bridge on
ws://127.0.0.1:<port>`; the same port is in
`~/Library/Application Support/ConduitTauri-dev/mobile-devices.json`. The installed Conduit
usually holds 8455, so the dev build usually lands on 8456.

**Physical iPhone** (development build):
```bash
npx expo run:ios --device
```
Plug in, unlock and tap **Trust**; if signing fails, open `ios/*.xcworkspace` in Xcode once
and pick a team under Signing & Capabilities. A free "Personal Team" signature lasts 7 days.
The dev build loads its JavaScript from Metro on the Mac, so the phone must reach the Mac
on the same Wi-Fi for that, separately from the Tailscale link to the bridge.

First native build runs prebuild + `pod install` + compile (minutes); rebuilds are fast.
Don't run two Metro instances at once; they fight over port 8081.

**Android** (development or release build; needs JDK 17 and the Android SDK, `ANDROID_HOME`
set). Turn on Developer options and USB debugging on the phone (some vendors, e.g. vivo, also
need "Install via USB"), plug in and allow the computer:
```bash
npx expo prebuild --platform android --clean   # regenerates android/ (gitignored)
npx expo run:android --device                  # debug build, JS from Metro
# or a standalone release APK (JS bundled, no Metro needed), for one phone's ABI:
cd android && ./gradlew assembleRelease -PreactNativeArchitectures=arm64-v8a
adb install -r app/build/outputs/apk/release/app-release.apk
```
Android has no SF Symbols: every icon goes through `src/components/androidSymbols.ts`, whose
keys are the only type `Icon` accepts, so an icon with no Material equivalent fails `tsc`.
The bridge is plain `ws://` inside the Tailscale tunnel, so release builds set
`usesCleartextTraffic` (via `expo-build-properties`).

On Windows, the computer's firewall must let the phone in: allow Conduit inbound on TCP
8455-8474 from `100.64.0.0/10` on the Private profile (Tailscale's network is Private).

## Releases and in-app updates

The phone app ships inside every Conduit release. `.github/workflows/release.yml` builds, from
the same `vX.Y.Z` tag as the desktop's `.dmg` and `.msi`:

- **Android:** `conduit-mobile-X.Y.Z-b<build>.apk`, signed with Conduit's release key. The phone
  checks the releases when it opens (at most every 6 hours; Settings -> App -> "Check
  automatically") and shows a badge on Settings. **Update** downloads the APK and opens Android's
  installer: no USB debugging, no adb. The first time, Android asks you to allow installs from
  Conduit.
- **iOS:** `conduit-mobile-X.Y.Z-unsigned.ipa`, an unsigned Release build. Install it with a
  sideloading tool (AltStore, Sideloadly), which signs it with your own Apple ID. App Store /
  TestFlight distribution needs an iOS distribution certificate and profile in the repository
  secrets; until then there are no in-app updates on iOS.

To check a phone change before a release, run the workflow by hand (Actions -> Release -> Run
workflow, on your branch): it builds both apps as artifacts and publishes nothing.

- `<build>` is the Android versionCode and the iOS build number, derived from the version so it
  only ever goes up: `((major*1000 + minor)*1000 + patch)*10 + 9` (0.51.0 -> 510009); a
  prerelease `-rcN` ends in N instead of 9. The app's version name is the Conduit version.
  Prereleases are never offered as an update. Local builds keep `app.json`'s version and
  versionCode 1, so any published build counts as newer.
- Builds 100 and 101 were published on their own as `mobile-b<build>` releases. The app still
  reads those, but they cannot see the new releases: install the first Conduit release's APK
  over them once by hand (same key, so no uninstall and no re-pairing).
- **Signing.** Android installs an update only over an app signed with the same key. Release
  builds are signed with Conduit's own key (`plugins/withReleaseSigning.js` reads
  `CONDUIT_KEYSTORE`, `CONDUIT_KEYSTORE_PASSWORD`, `CONDUIT_KEY_ALIAS` and
  `CONDUIT_KEY_PASSWORD` at build time), never the template's public debug key. The workflow
  refuses to publish without the four repository secrets `MOBILE_KEYSTORE_BASE64`,
  `MOBILE_KEYSTORE_PASSWORD`, `MOBILE_KEY_ALIAS` and `MOBILE_KEY_PASSWORD`, and fails if the APK
  turns out debug-signed. Create the key once, outside the repository:
  ```powershell
  & ./mobile/scripts/New-ReleaseKey.ps1 -OutFile "$HOME/conduit-keys/conduit-release.jks" -SetSecrets
  ```
  Keep the `.jks` and its password (left on your clipboard, never printed) in a password manager.
  Losing the key means every phone must uninstall Conduit once (and pair again) to take builds
  signed with a new one. The same applies once, when moving from a hand-installed debug-signed
  build to the first released one.
- A local build signed with the release key installs over a released one:
  `CONDUIT_KEYSTORE=... CONDUIT_KEYSTORE_PASSWORD=... CONDUIT_KEY_ALIAS=... CONDUIT_KEY_PASSWORD=...
  ./gradlew assembleRelease`.

## Tablets, landscape and split screen

The app rotates and follows the WINDOW, not the device: a tablet, a phone in landscape and an
Android split-screen or freeform window all resize it live. From 720 dp wide (`logic/split.ts`)
the session list (or the general chats list) stays beside whatever is open (a chat, a general
chat, a session's files) and the open row is marked. Drag the divider to resize the list, or tap
it to reset. Settings -> Appearance -> "Side-by-side on wide screens" turns it off. A wide chat
pane keeps a readable centred column. One chat is attached at a time, so the right pane shows one
conversation; picking another row swaps it (`navRef.ts openPane`).

## First-time pairing (a real phone)

1. Install Tailscale on the phone and sign in to the same tailnet as the computer.
2. On the computer: Conduit → Settings → Mobile → turn on mobile access, then **Pair a phone**.
   A one-time QR code appears (valid 5 minutes, single use).
3. On the phone: **Scan QR code** and point it at the computer's screen. (Or **Enter address**
   with the computer's Tailscale name or `100.x` address and the port shown in Settings → Mobile.)
4. The computer shows a prompt with a 4-digit code. Check it matches the phone and approve.
5. The phone remembers the computer. Other computers on the same tailnet that run Conduit
   appear on the Connect screen once one is paired, and can ask to pair the same way.

## Attachments, session actions and port mirroring

- **"+" attaches** a photo, a camera shot or any file. Each uploads when picked (chunked
  `upload` frames; photos re-encoded to 2048 px JPEG first) into the session's
  `.conduit-uploads/` on the computer, and the message names it as `@<path>`. Up to 6 per
  message, 10 MB each. Steering (compact, clear) is in the session sheet.
- **Long-press a chat** to select it, tap others, then Stop or Delete. One `sessionaction`
  frame; the desktop runs its own stop/delete per session and skips private ones. A delete
  keeps the history and any worktree on the computer.
- **Port mirroring (Android).** `modules/port-mirror` is a foreground service that listens on
  the phone's `127.0.0.1:<port>` for every web app the computer's scan found and carries each
  connection through an authenticated tunnel to the same port on the computer. Only ports the
  scan found are reachable; debugger and Docker endpoints are never offered. While it is on,
  other apps and web pages on the phone can reach the mirrored ports too.

## Checks

```bash
npm test          # jest: pure logic (feed, pending cards, watch rules, files, ports, usage, ...)
npm run typecheck # tsc --noEmit (strict)
```

CI runs both on every PR (the `mobile` job in `.github/workflows/ci.yml`). The Kotlin
watcher's rules have JVM unit tests in `modules/bg-watch/android/src/test`. CI's `kotlin-rules`
job compiles `WatchRules.kt` + `NativeLogRules.kt` and their tests with plain `kotlinc` (they use
nothing Android, only `org.json`) and runs them with JUnit, no Android SDK needed. Locally they
also run through the Android build (`./gradlew :bg-watch:testDebugUnitTest` after `expo prebuild`).

**Does every message arrive, exactly once?** `node scripts/delivery-check.mjs` answers that
against a real Conduit (Linux, with tmux and a display; `xvfb-run` will do). It starts a debug
build in a temporary home folder, with a stand-in agent that writes down what it receives, runs
the phone's own sending code over a real socket, and cuts the link at each step; it restarts
Conduit between two sends of one message, and kills it while one is being typed. About 45
seconds. Build first: `pnpm tauri build --debug --no-bundle` in the repository's root. A later
`cargo test` replaces that binary with one whose window is empty ("waited 40 s for the project"),
so build again, or pass a copy with `--app`.

## Layout

```
App.tsx                      root: providers, tabs (Sessions, Chats, Apps, Settings), stacks
src/bridge/                  BridgeClient (one socket), LiveProvider (state), protocol, probe
src/data/                    prefs, paired computers (Keychain/Keystore), BgWatch + PortMirror providers
src/logic/                   pure, jest-tested logic: feed, pending, banner, watch, files,
                             ports, usage, general chat, session header/options, pairing...
src/components/              chat bubbles, composer, pending cards, usage meters, glass UI
src/screens/                 Connect, Pair, Chats (sessions), Chat, Sheets, Files, FileView,
                             General (chats), GeneralChat, GeneralOptions, NewChat, Apps, Settings
src/theme/                   Warm palettes, type scale, tab-bar clearance
modules/bg-watch/            Android foreground service: background notifications (Kotlin)
modules/port-mirror/         Android foreground service: localhost port mirroring (Kotlin)
modules/app-update/          Android: installed version + hand-off to the system installer (Kotlin)
plugins/withReleaseSigning.js  config plugin: release builds signed with Conduit's own key
app.config.js                app.json + the release build number (CONDUIT_MOBILE_BUILD)
```

The three `modules/` are local Expo native modules, linked by `expo prebuild`. They are
Android-only; on iOS `requireOptionalNativeModule` returns null and the app hides or explains
the feature.

## Next

- iOS: push notifications (APNs) and port mirroring have no iOS counterpart yet.
- Verify on a real iPhone: the Tailscale hop, ATS on device, and the QR camera scan.
