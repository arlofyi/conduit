# Memory Stage 0: Privacy Gaps Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close six ways a private session's content can leave it in today's Conduit, before any shared memory is built on top.

**Architecture:** Six small, independent fixes at existing decision points: the Continuity switch, the vault's chat check, the markdown sanitiser, the fleet spawn, the private-mode gates, and the session's spawn environment. No new subsystem.

**Tech Stack:** Rust (Tauri 2 core, `cargo test`), TypeScript (vitest), no new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-19-memory-ledger-and-tiered-vaults-design.md` (sections 3, 6.6, 7 stage 0, 8 item 1).

## Global Constraints

- Branch: `fix/private-session-gaps`, created from `docs/memory-redesign`. Never push or merge to `main` without the owner's word.
- Commits: Conventional Commits, scoped. No `Co-Authored-By`, no AI attribution of any kind. Commit as `git -c user.name='Usman Kaisser' -c user.email='usman@arlo.fyi' commit ...`.
- Private means `silo || local_only` on the session (`Store::is_session_siloed`, `Store::is_session_local_only`).
- A new field on a persisted struct is `#[serde(default)]` and skipped when empty. `state.json` written by this build must load in the build before it.
- Never print a link's whole address in UI text; name the host only (`hostOf` in `src/plainError.ts`).
- No version bump. Every user-visible change gets a bullet under `## Unreleased` in `CHANGELOG.md`.
- The checkout is on a slow NTFS drive: run cargo with `CARGO_TARGET_DIR="$HOME/.cache/conduit-target"`.
- Pre-PR checks, all must pass before the work is called done: `pnpm exec tsc --noEmit`, `pnpm test`, `pnpm build`, `cargo fmt --check --manifest-path src-tauri/Cargo.toml`, `cargo clippy --manifest-path src-tauri/Cargo.toml -- -D warnings`, `cargo test --manifest-path src-tauri/Cargo.toml`.
- Read the `CLAUDE.md` section named in each task before editing that area.

## Review Focus

1. A remote image written as raw HTML in a note (`<img src="https://...">`) must be parked exactly like a markdown image. (Task 3)
2. A scheme in capitals (`HTTPS://EXAMPLE.com/a.png`) and a protocol-relative address (`//example.com/a.png`) must not load. (Task 3)
3. A worker started by a project Lead has no parent session: it gets default privacy and no parent key is written. (Task 4)
4. A chat that is both phone-reachable and has read a private session is still capped at read; with chats switched off it gets nothing. (Task 2)
5. A `state.json` from before this change loads, and a session with no parent writes no `parentSessionId` key. (Task 4)

---

### Task 1: Continuity is never given to a private session

Read `CLAUDE.md` "Where the continuity panels live".

**Files:**
- Modify: `src-tauri/src/continuity.rs` (function at about line 103, tests at about line 142)
- Modify: `src-tauri/src/lib.rs` (call site at about lines 399 to 408)

**Interfaces:**
- Produces: `pub fn continuity_enabled(board_enabled: bool, is_claude: bool, shell_only: bool, private: bool, node: Option<(u32, u32)>) -> bool`

- [ ] **Step 1: Write the failing test** in `continuity.rs`'s test module, and add `false` as the new fourth argument to every existing call there.

```rust
#[test]
fn continuity_is_off_for_a_private_session() {
    assert!(!continuity_enabled(true, true, false, true, Some((24, 0))));
    assert!(continuity_enabled(true, true, false, false, Some((24, 0))));
}
```

- [ ] **Step 2: Run** `cargo test --manifest-path src-tauri/Cargo.toml continuity_` and see it fail to compile.
- [ ] **Step 3: Add the `private` parameter**; the result is false whenever it is true.
- [ ] **Step 4: Update the call site in `lib.rs`.** Compute `let private = store.is_session_siloed(&session_id) || store.is_session_local_only(&session_id);`, add `&& !private` to `continuity_precheck` so the Node probe is skipped, and pass `private`.
- [ ] **Step 5: Run** the same test command; expect PASS. Run `cargo test --manifest-path src-tauri/Cargo.toml --lib` and expect no failures.
- [ ] **Step 6: Commit** `fix(continuity): never load Continuity into a private session`.

### Task 2: A chat that has read a private session cannot write the vault

Read `CLAUDE.md` "Agents and the vault" and the root-chat notes on `peeked_private`.

**Files:**
- Modify: `src-tauri/src/docs_access.rs` (`chat_caller`, about line 82; tests at the bottom)
- Check: `src-tauri/src/root_chat.rs` where `docs_mcp::allowed_tool_names` is called for a chat

**Interfaces:**
- Consumes: `RootChat.phone`, `RootChat.peeked_private` (`store.rs`), `Level` and `AgentAccess` (`docs_access.rs`)
- Produces: `chat_caller` returns at most `Level::Read` when `chat.phone || chat.peeked_private`

- [ ] **Step 1: Write the failing tests**, building chats the way the file's existing tests do.

```rust
#[test]
fn a_chat_that_read_a_private_session_never_writes() {
    let access = AgentAccess { root_chat: Level::Write, ..Default::default() };
    let chat = RootChat { peeked_private: true, ..chat("c1") };
    assert_eq!(chat_caller(&[chat], &access, "c1").unwrap().level, Level::Read);
}

#[test]
fn a_phone_chat_that_read_a_private_session_is_still_read_and_off_stays_off() {
    let chat = RootChat { phone: true, peeked_private: true, ..chat("c1") };
    let write = AgentAccess { root_chat: Level::Write, ..Default::default() };
    assert_eq!(chat_caller(&[chat.clone()], &write, "c1").unwrap().level, Level::Read);
    let off = AgentAccess { root_chat: Level::Off, ..Default::default() };
    assert!(chat_caller(&[chat], &off, "c1").is_none());
}
```

If the test module has no `chat(id)` helper, add one that returns a `RootChat` with every other field at its default.

- [ ] **Step 2: Run** `cargo test --manifest-path src-tauri/Cargo.toml docs_access` and see the first test fail.
- [ ] **Step 3: Change the cap** in `chat_caller` to apply when `chat.phone || chat.peeked_private`.
- [ ] **Step 4: Check the allow list.** Find every call of `allowed_tool_names(` for a chat. Each must take its level from `chat_caller`, so a capped chat is not handed the write tools by name. Fix any that reads `access.root_chat` directly, with a test beside it.
- [ ] **Step 5: Run** the test command; expect PASS.
- [ ] **Step 6: Commit** `fix(docs): a chat that read a private session is capped at read`.

### Task 3: Remote images do not load until clicked

Read `CLAUDE.md` "Where file links and viewers live" and "Where Docs lives" (the reader's sanitiser rules).

**Files:**
- Create: `src/remoteImage.ts`, `src/remoteImage.test.ts`
- Modify: `src/markdown.ts` (`filterAttrs`), `src/agents/lib/markdown.ts` (its own `filterAttrs` copy), `src/docs/reading.ts` (the `image` renderer and `READING_ALLOWED`), `src/richContent.ts` (`handleRichClick`), `src/docs/NoteReader.tsx` (`onClick`), `src/theme.css`
- Test: `src/markdown.test.ts`, `src/docs/reading.test.ts`, `src/docs/editor/preview.test.ts`

**Interfaces:**
- Produces, in `src/remoteImage.ts` (pure, no store, no Tauri):
  - `export const REMOTE_ATTR = "data-remote-src"`
  - `export function isRemoteImageSrc(src: string): boolean` true for `http:` and `https:` in any letter case
  - `export function parkRemoteImage(img: Element): void` moves `src` to `data-remote-src`, removes `src`, adds class `remote-image`, and sets `alt` to `Remote image from <host>. Click to load.` (the original `alt` moves to `title`)
  - `export function revealRemoteImage(img: Element): boolean` puts `data-remote-src` back into `src`, removes the attribute and the class, restores `alt` from `title`; false when the element was not parked

- [ ] **Step 1: Write the failing tests.** In `src/remoteImage.test.ts` (same DOM setup as `src/docs/reading.test.ts`):

```ts
it("parks and reveals", () => {
  const img = el('<img src="https://example.com/p.png?d=secret" alt="chart">');
  parkRemoteImage(img);
  expect(img.hasAttribute("src")).toBe(false);
  expect(img.getAttribute(REMOTE_ATTR)).toBe("https://example.com/p.png?d=secret");
  expect(img.getAttribute("alt")).toBe("Remote image from example.com. Click to load.");
  expect(revealRemoteImage(img)).toBe(true);
  expect(img.getAttribute("src")).toBe("https://example.com/p.png?d=secret");
  expect(img.getAttribute("alt")).toBe("chart");
});
it("knows a remote address in any case, and nothing else", () => {
  expect(isRemoteImageSrc("HTTPS://EXAMPLE.com/a.png")).toBe(true);
  expect(isRemoteImageSrc("data:image/png;base64,AAAA")).toBe(false);
  expect(isRemoteImageSrc("img/a.png")).toBe(false);
});
```

In `src/docs/reading.test.ts`, replace "leaves a remote image alone" with:

```ts
it("parks a remote image, markdown or raw HTML", () => {
  for (const src of ["![a](https://example.com/p.png)", '<img src="https://example.com/p.png">']) {
    const img = dom(renderNote(src, ctx)).querySelector("img")!;
    expect(img.hasAttribute("src")).toBe(false);
    expect(img.getAttribute("data-remote-src")).toBe("https://example.com/p.png");
  }
});
it("never loads a protocol-relative image", () => {
  const img = dom(renderNote('<img src="//example.com/a.png">', ctx)).querySelector("img");
  expect(img?.hasAttribute("src") ?? false).toBe(false);
});
```

In `src/markdown.test.ts` add the same two assertions against `renderMarkdown`, plus one that `data:image/png` keeps its `src`.

- [ ] **Step 2: Run** `pnpm exec vitest run src/remoteImage.test.ts src/docs/reading.test.ts src/markdown.test.ts` and see them fail.
- [ ] **Step 3: Implement `src/remoteImage.ts`.** Take the host with `new URL(src).host` inside a try; on failure use the word "elsewhere".
- [ ] **Step 4: Park in both sanitisers.** In each `filterAttrs`, after the attribute loop, call `parkRemoteImage` for an `img` whose surviving `src` is remote, and exempt `data-remote-src` and the `remote-image` class from the allow-list filter the same way `data-local-src` is exempted. In `reading.ts`, the `image` renderer keeps emitting `src`; the sanitiser parks it.
- [ ] **Step 5: Reveal on click.** In `handleRichClick` and in `NoteReader`'s `onClick`, when the click target is an `img.remote-image`, call `revealRemoteImage` and stop. Add a `.remote-image` rule in `theme.css`: a bordered inline block with the pointer cursor, so the placeholder text is visibly a control.
- [ ] **Step 6: Live Preview.** Read how `src/docs/editor/preview.ts` marks images. Add to `preview.test.ts`: a line `![a](https://example.com/p.png)` yields no image widget mark. Make it so if it does not hold.
- [ ] **Step 7: Run** the vitest command from step 2 plus `pnpm exec vitest run src/docs/editor/preview.test.ts`; expect PASS. Run `pnpm exec tsc --noEmit`.
- [ ] **Step 8: Commit** `fix(markdown): remote images wait for a click`.

### Task 4: A fleet worker inherits its parent's privacy, and the parent is recorded

Read `CLAUDE.md` "Where the fleet/Conductor orchestration lives" and "Where session persistence's safety net lives".

**Files:**
- Modify: `src-tauri/src/store.rs` (`Session`, a new pure function, a new setter, tests)
- Modify: `src-tauri/src/fleet_mcp.rs` (the `fleet_spawn` arm, about lines 442 to 470)

**Interfaces:**
- Produces:
  - `Session.parent_session_id: Option<String>` with `#[serde(default, skip_serializing_if = "Option::is_none")]`
  - `pub fn inherited_trust(parent: Option<&Session>, model_tier: Option<String>, effort: Option<String>) -> SessionTrust`: with a parent it copies `clearance`, `silo`, `local_only`; without one those are the defaults
  - `pub fn set_session_parent(&self, session_id: &str, parent_id: &str)` on `Store`

- [ ] **Step 1: Write the failing tests** in `store.rs`.

```rust
#[test]
fn a_worker_inherits_its_parents_privacy() {
    let parent = Session { silo: true, local_only: true, clearance: Clearance::Confidential, ..session("p") };
    let t = inherited_trust(Some(&parent), Some("cheap".into()), None);
    assert!(t.silo && t.local_only);
    assert_eq!(t.clearance, Clearance::Confidential);
    assert_eq!(t.model_tier.as_deref(), Some("cheap"));
}
#[test]
fn a_worker_with_no_parent_session_gets_defaults() {
    let t = inherited_trust(None, None, None);
    assert!(!t.silo && !t.local_only);
}
#[test]
fn a_session_without_a_parent_writes_no_parent_key_and_old_state_loads() {
    let s: Session = serde_json::from_str(OLD_SESSION_JSON).unwrap();
    assert!(s.parent_session_id.is_none());
    assert!(!serde_json::to_string(&s).unwrap().contains("parentSessionId"));
}
```

Use the test module's existing session builder for `session("p")`, and for `OLD_SESSION_JSON` a session object as an earlier build writes it (copy one from an existing compatibility test in the file).

- [ ] **Step 2: Run** `cargo test --manifest-path src-tauri/Cargo.toml inherit` and `... parent_key`; see them fail to compile.
- [ ] **Step 3: Add the field, the function and the setter.**
- [ ] **Step 4: Use them in `fleet_spawn`.** When the caller is a session (a Conductor), look it up and pass it as the parent; when the caller is a Lead, pass `None`. Replace the `SessionTrust { model_tier, effort, ..Default::default() }` literal with `inherited_trust(...)`, call `set_session_trust` always (not only when a tier or effort was given), and call `set_session_parent` when there is a parent.
- [ ] **Step 5: Run** the tests; expect PASS. Run `cargo test --manifest-path src-tauri/Cargo.toml fleet` for regressions.
- [ ] **Step 6: Commit** `fix(fleet): a worker inherits its parent's privacy`.

### Task 5: Silo and local-only mean the same with private mode on or off

Read the comment on `TrustSettings` in `store.rs` and `CLAUDE.md` "Where per-agent model endpoints live" and "Where the endpoint pool lives".

**Files:**
- Modify: `src-tauri/src/store.rs` (new function, the `TrustSettings` comment, tests)
- Modify: `src-tauri/src/lib.rs` (about lines 687, 701, 749, 3052)
- Modify: `src-tauri/src/fleet_mcp.rs`, `src-tauri/src/fleet_wait.rs` (every gate that checks private mode before `can_read`)

**Interfaces:**
- Produces: `pub fn may_read_session(private_mode: bool, caller: &Session, target: &Session) -> bool`. True for the session itself. False for any other caller when `target.silo`, whatever `private_mode` is. Otherwise `!private_mode || can_read(caller, target)`.

- [ ] **Step 1: Write the failing tests** in `store.rs`.

```rust
#[test]
fn a_siloed_session_is_unreadable_with_private_mode_off() {
    let a = session("a");
    let silo = Session { silo: true, ..session("s") };
    assert!(!may_read_session(false, &a, &silo));
    assert!(may_read_session(false, &silo, &silo));
}
#[test]
fn clearance_applies_only_under_private_mode() {
    let low = session("l");
    let high = Session { clearance: Clearance::Confidential, ..session("h") };
    assert!(may_read_session(false, &low, &high));
    assert!(!may_read_session(true, &low, &high));
}
```

- [ ] **Step 2: Run** `cargo test --manifest-path src-tauri/Cargo.toml may_read_session`; see it fail to compile.
- [ ] **Step 3: Implement `may_read_session`** and route every fleet read gate through it (`grep -n "can_read(" src-tauri/src` lists them).
- [ ] **Step 4: Drop `store.is_private_mode() &&`** from the four `lib.rs` sites, so a siloed session's remote stream is always suppressed and a local-only session's endpoint must always be local. Rewrite the `TrustSettings` comment: private mode now switches only the clearance rule.
- [ ] **Step 5: Run** `cargo test --manifest-path src-tauri/Cargo.toml --lib`; expect PASS. Fix any test that pinned the old wording.
- [ ] **Step 6: Commit** `fix(trust): silo and local-only apply whether or not private mode is on`.

### Task 6: A private Claude session stays out of the repository's shared auto memory

**Files:**
- Modify: `src-tauri/src/pty.rs` (the session environment near line 811 and the `cmd.env` block near line 923; a new pure function; tests)
- Modify: `src-tauri/src/lib.rs` (pass the private flag into the spawn, the way `suppress_remote` is passed)

**Interfaces:**
- Produces: `fn private_session_env(agent: AgentId, private: bool) -> Vec<(String, String)>`

- [ ] **Step 1: Confirm the switch.** Fetch `https://code.claude.com/docs/en/memory` and find the environment variable that turns auto memory off (expected: `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`). Copy the sentence into the commit body. If the page names a different switch, use that one in every step below.
- [ ] **Step 2: Write the failing test** in `pty.rs`.

```rust
#[test]
fn only_a_private_claude_session_turns_auto_memory_off() {
    let on = private_session_env(AgentId::Claude, true);
    assert_eq!(on, vec![("CLAUDE_CODE_DISABLE_AUTO_MEMORY".to_string(), "1".to_string())]);
    assert!(private_session_env(AgentId::Claude, false).is_empty());
    assert!(private_session_env(AgentId::Codex, true).is_empty());
}
```

- [ ] **Step 3: Run** `cargo test --manifest-path src-tauri/Cargo.toml auto_memory`; see it fail to compile.
- [ ] **Step 4: Implement it and wire both paths:** extend `session_env` (the export line, for tmux) and set the same pairs with `cmd.env` (Windows has no tmux). Pass `private` from `lib.rs`.
- [ ] **Step 5: Run** the test; expect PASS.
- [ ] **Step 6: Check it for real.** `CONDUIT_DATA_DIR_NAME=ConduitTauri-dev pnpm tauri dev`, mark a Claude session sensitive, ask it to remember a made-up fact, and confirm no file under that account's `projects/<repo>/memory/` changed. Write the result in the pull request text. If the app cannot be run here, say so there; do not claim it.
- [ ] **Step 7: Commit** `fix(pty): a private Claude session does not use shared auto memory`.

### Task 7: Changelog, CLAUDE.md, checks

**Files:**
- Modify: `CHANGELOG.md`, `CLAUDE.md`

- [ ] **Step 1: Add under `## Unreleased`**, one bullet each, written for a person using the app: Fixed, private sessions no longer get Continuity; Fixed, a chat that has read a private session can no longer write to the vault; Fixed, remote images in notes and chats wait for a click; Fixed, a worker inherits its Conductor's privacy; Changed, "sensitive" and "local only" now apply whether or not private mode is on; Fixed, a private Claude session no longer shares Claude's own project memory.
- [ ] **Step 2: Update `CLAUDE.md`** where it now states the old behaviour: the Continuity sections (the privacy gate), "Agents and the vault" (the capped chat), "Where file links and viewers live" (parked remote images and `src/remoteImage.ts`), the fleet section (inheritance and `parent_session_id`), and the two endpoint sections (private mode no longer gates local-only).
- [ ] **Step 3: Run every pre-PR check** from Global Constraints. All must pass.
- [ ] **Step 4: Commit** `docs: record the private-session fixes`.

## As built

**Commits** (`fix/private-session-gaps`, from `docs/memory-redesign` `d865d3b`): `f5d2261` Continuity off for
private sessions; `b224ad8` peeked chat capped at read; `04b0589`, `905c351` remote images wait for a click;
`0457872` workers inherit privacy; `716043b` silo and local-only in both modes; `bd47708` auto memory off for a
private Claude session; `f762698` docs. Run file `f8bbb1a`. Review fix pass: `1a4789b` remote images by
exclusion and the Mermaid image node; `a44d205` the auto-memory switch kept off the tmux client; `95d15ba` the
screens say the silo applies in both modes; `f362abe` docs.

**Pre-PR checks after the fix pass** (2026-12-19): `cargo fmt --check` exit 0; `pnpm exec tsc --noEmit` exit 0;
`cargo clippy -- -D warnings` exit 0; `cargo test` exit 0 (lib 2054 passed, 3 ignored; integration green);
`pnpm test --maxWorkers=4` exit 0 (193 files, 2370 tests); `pnpm build` exit 0. With 8 workers two file-scanning
seam tests time out on this NTFS drive; they pass alone and with 4 workers.

**Final review:** a fresh reviewer found 1 Critical and 5 Important. Fixed, each with a test that failed first: a
remote image respelled with a tab or a control character loaded on draw (Critical); a Mermaid image node fetched
its image while drawing; the auto-memory switch on the tmux client reached every later session; the screens still
said the silo needed private mode and hid its lock.

**Rulings**, each with its cost if wrong:
- `src/agents/lib/remoteImage.ts` is a copy of `src/remoteImage.ts`, because `src/agents` imports nothing of
  Conduit's. Cost: two copies to keep in step (both tested).
- Hired-agent chats park remote images but offer no click to load: `agents.css` hides every `.prose img`. Cost: if
  images are ever shown there, a reveal must be added.
- Owner-approved: `fleet_peek` and `root_mcp::peek_allowed` use `may_read_session`; `readable_by` and `fleet_wait`
  stay on `can_read`. A desktop root chat cannot read a siloed session in either mode.
- A sensitive Conductor cannot read its sensitive workers; kept per spec 6.6 and documented. Cost: a small
  exception later if the owner wants one.
- Auto memory off is recorded as not checked live. Cost: none; the claim is honest.
- Sessions started by other routes (`conduit --agent` from a private session, the Work tracker, `dispatch_work`,
  Claude subagents) do not inherit privacy; a peeked chat's other outputs (dispatch briefs, its MCP servers,
  forks) are not capped. Both are outside this plan. Cost: those paths stay open until stage 2 or 3.

**Deferred minors:** stale comments (`store.rs:121`, `:255`, `:2917`, `fleet_mcp.rs:371`, `providers.ts:89`,
`newSessionOptions.ts:60`); the changelog line that a local-only session "always needs a local model endpoint"
overstates it; the `fleet-spawn` event carries the session before trust and parent are written (about 300 ms);
no test of the `fleet_spawn` wiring or `Store::set_session_parent`; a parked image's own title is overwritten by
its alt; the placeholder is not reachable by keyboard; `src/agents/README.md` lacks rows for the remote-image
copy; the owner has not acknowledged dropping click-to-load in `useProseClicks`.

**Measurements:** `CLAUDE_CODE_DISABLE_AUTO_MEMORY` is in Claude Code's memory documentation (read twice, by the
builder and by the reviewer). Not run against a live session.

**Not verified:** the live private-session check (needs someone at the app's window); macOS and Windows webviews
for the image parking (the reviewer tested WebKitGTK 4.1 only).

**Not compiled here:** no `#[cfg(windows)]` or macOS-only arm was added.

**New dependencies:** none.
