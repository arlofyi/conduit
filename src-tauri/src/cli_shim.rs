//! The `conduit` command's text, and putting it on disk.
//!
//! The shim is GENERATED, not bundled. Tauri's resource bundler does not reliably
//! preserve the executable bit, and Windows needs different content anyway; writing it
//! from Rust gives one code path that knows both the text and the mode. It keeps the
//! property bundling was for -- the installed app is what wrote it, so it cannot drift
//! from the app version -- and it matches how `hooks.rs` already generates its scripts.

use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;

/// Present in every generated shim. `remove` refuses to delete a file without it (or a
/// legacy marker), so it can never destroy an unrelated `conduit` the user put on PATH
/// themselves.
pub const SHIM_MARKER: &str = "conduit-cli-shim-v6";

/// Markers of shims earlier Conduit versions wrote. Still ours: `install` replaces them
/// and `remove` deletes them; `status` reports them as installed but outdated.
/// v2: the Windows shim did not report its codepage, and broke on a `)` in a path.
/// v3: no `run` / `wait` / `read` / `jobs` / `kill` subcommands.
/// v4: answered every call itself; a Conduit Code command (`conduit login`, bare
/// `conduit`) was read as a path to open.
pub const LEGACY_MARKERS: &[&str] = &[
    "conduit-cli-shim-v1",
    "conduit-cli-shim-v2",
    "conduit-cli-shim-v3",
    "conduit-cli-shim-v4",
    "conduit-cli-shim-v5",
];

/// The contract both `conduit` commands follow, so the answer does not depend on which
/// one `PATH` finds. Conduit Code (npm `@conduitcode/cli`) installs a `conduit` too; the
/// text lives in its repo at `docs/conduit-bin-contract.md` and it pins the same lists.
/// A new verb or leading flag here bumps this number in both.
pub const BIN_CONTRACT_VERSION: u32 = 1;

/// First arguments that are this app's besides its verbs and a path: the manual, and
/// the open form's own flags written before the path. `--model` and `--effort` are
/// deliberately absent -- both products have them, and leading a call they are
/// Conduit Code's.
pub const APP_FIRST_FLAGS: &[&str] = &[
    "--skill",
    "-a",
    "--agent",
    "--worktree",
    "--name",
    "--prompt-file",
    "--provider",
];

/// How Conduit Code is reached. Never `conduit`: that name is the one being shared.
pub const CODE_BIN: &str = "conduit-code";

/// Set for the process a `conduit` hands a call to. A `conduit` that sees it answers
/// the call itself, so two of them can never pass one call back and forth.
pub const HANDOFF_ENV: &str = "CONDUIT_BIN_HANDOFF";

/// Whether a file's text is a shim some Conduit version wrote.
fn is_ours(text: &str) -> bool {
    text.contains(SHIM_MARKER) || LEGACY_MARKERS.iter().any(|m| text.contains(m))
}

/// What `conduit --skill` prints: the manual an AGENT reads to use this command.
///
/// Kept beside the shim that implements it, and a test checks every subcommand the shim
/// accepts is taught here and nothing is taught that it does not accept. A manual that
/// drifts from the tool is worse than none: an agent follows it exactly.
///
/// Plain text on purpose (it is embedded in a shell here-document and a batch file is
/// never asked for it), and written for a reader that will do literally what it says.
pub const SKILL: &str = r#"# conduit: the command line of the Conduit app

You are running inside Conduit, a desktop app that runs coding agents side by side.
`$CONDUIT_SESSION_ID` is set when you are in one of its sessions. This command talks to
the running app. It never needs a password; it works only on this computer.

## Do not block yourself on slow commands

Your own shell tool holds you until its command ends: no messages reach you, and a long
build can outlive the tool's time limit. Hand slow commands (builds, test suites,
installs, CI watches, dev servers) to Conduit instead.

    conduit run --bg --name build -- cargo build --release
    conduit wait j1                 # blocks until it ends; exits with ITS exit code
    conduit read j1 --lines 80      # the end of its output

- `conduit run --bg ...` prints a job id such as `j1` and returns at once.
- Several words after `--` are a program and its arguments, each kept as one word.
  A single quoted string is a shell command as written:
  `conduit run --bg "cd app && pnpm test"`.
- Without `--bg`, `conduit run` waits, prints the output, and exits with the command's
  exit code. After `--timeout <seconds>` (default 180) it exits 124 and says
  `still running as j1`. The command KEEPS RUNNING: wait for it, do not start it again.
- `conduit wait <job> --timeout <seconds>` exits 124 when the job is still running. That
  is a check-in, not a failure: wait again, or do other work first.
- `conduit jobs` lists every job: id, state, exit code, name, command.
- `conduit kill <job>` stops one and everything it started.
- Never `sleep` to wait for a job. Use `conduit wait`.
- The person sees your jobs in Conduit's Jobs tab and can stop them.
- A job runs in the directory you called `conduit run` from, with your PATH.
- Output is kept to the last 256 KB per job. For more, redirect to a file in the command.

## Say what you are doing

If your status in Conduit's sidebar is wrong or missing, report it:

    conduit report --state working
    conduit report --state blocked --kind permission --message "Allow the deploy?"
    conduit report --state idle

- States: `working` (a turn started), `idle` (ready for input), `blocked` (you need the
  person; `--kind permission` or `--kind question` says what for), `error` (the turn
  failed; `--kind` is a short reason such as `rate_limit`).
- `--seq <n>` with a number that only goes up (a timestamp works) lets Conduit drop a
  report that arrives late. Use it if you report from the background.
- Outside a Conduit session this does nothing and succeeds, so it is safe in any script.
- Most agents never need this: Conduit already follows the usual ones through their hooks.

## Open a project or start another session

    conduit .                                   # open this folder as a project
    conduit . --agent claude --name review      # and start one new session in it
    conduit . --agent claude --worktree fix-auth --prompt-file /abs/path/brief.md

- `--agent <id>` starts ONE new session. Start one only when the person asked for it.
- `--worktree <slug>` gives that session its own git worktree and branch (lowercase
  letters, digits, single hyphens).
- `--prompt-file <absolute path>` is the session's first message (UTF-8, at most 64 KB).
- `--provider`, `--model`, `--effort` choose what the new session runs on.

## Limits to respect

- At most 16 jobs run at once. Kill jobs you no longer need.
- Jobs belong to the session that started them and end when that session is deleted.
- On Windows only `conduit <path>` works; `run`, `wait`, `read`, `jobs`, `kill` and
  `report` are refused there.
"#;

pub fn shim_file_name() -> &'static str {
    if cfg!(windows) {
        "conduit.cmd"
    } else {
        "conduit"
    }
}

pub fn shim_text() -> String {
    if cfg!(windows) {
        // CRLF, not the LF the source literal carries: cmd.exe finds `goto` labels by
        // re-reading the file, and with bare LF endings that search can land mid-line and
        // run a fragment of it as a command (`'m' is not recognized ...`). The v2 shim's
        // many labels made that reachable; v1 only got lucky.
        shim_cmd().replace('\n', "\r\n")
    } else {
        shim_sh()
    }
}

pub fn shim_sh() -> String {
    let first_flags = APP_FIRST_FLAGS.join("|");
    format!(
        r##"#!/bin/sh
# {SHIM_MARKER} — generated by Conduit. Do not edit; reinstall from Settings.
set -eu

usage() {{
  echo "usage: conduit <path> [--agent <id>] [--worktree <slug>] [--name <text>] [--prompt-file <file>] [--provider <p>] [--model <m>] [--effort <e>]" >&2
  echo "       conduit run [--bg] [--name <text>] [--timeout <seconds>] [--] <command>..." >&2
  echo "       conduit wait <job> [--timeout <seconds>]" >&2
  echo "       conduit read <job> [--lines <n>]" >&2
  echo "       conduit jobs" >&2
  echo "       conduit kill <job>" >&2
  echo "       conduit report --state <working|idle|blocked|error> [--kind <text>] [--message <text>] [--seq <n>]" >&2
  echo "       conduit --skill        (the manual for an agent using this command)" >&2
  exit 2
}}

# The JSON string body for $1: backslash, double quote and every control character
# escaped. awk, not sed: sed reads line by line and never sees the newlines it must
# escape. The trailing newline printf adds is what awk splits off as the last record.
json_esc() {{
  printf '%s\n' "$1" | LC_ALL=C awk '
    BEGIN {{
      for (i = 1; i < 32; i++) m[sprintf("%c", i)] = sprintf("\\u%04x", i)
      m["\\"] = "\\\\"; m["\""] = "\\\""; m["\t"] = "\\t"; m["\r"] = "\\r"
    }}
    {{
      if (NR > 1) printf "%s", "\\n"
      n = length($0)
      for (i = 1; i <= n; i++) {{ c = substr($0, i, 1); printf "%s", ((c in m) ? m[c] : c) }}
    }}'
}}

# ---- jobs: slow commands handed to Conduit instead of run in the caller's own shell ----
#
# `conduit run --bg -- cargo build` starts the command in Conduit and prints its job id;
# `conduit wait` blocks on it, `conduit read` prints its output. A job never cold-starts
# Conduit: with nothing running there is nowhere for it to run.

data_dir() {{
  name="${{CONDUIT_DATA_DIR_NAME:-ConduitTauri}}"
  case "$(uname -s)" in
    Darwin) base="$HOME/Library/Application Support" ;;
    *) base="${{XDG_DATA_HOME:-$HOME/.local/share}}" ;;
  esac
  dir="$base/$name"
}}

# One argument as a single shell word, so `conduit run -- grep "a b" f` reaches the job's
# shell with its quoting intact.
sh_quote() {{
  # The trailing x keeps the argument's own final newlines: command substitution strips
  # them, and an argument like a printf format ends in one.
  quoted=$(printf '%sx' "$1" | sed "s/'/'\\\\''/g")
  printf "'%s'" "${{quoted%x}}"
}}

is_number() {{
  case "$1" in ''|*[!0123456789]*) return 1 ;; *) return 0 ;; esac
}}

# The token goes to curl on its standard input (-K -), never as an argument: every user of
# the computer can list a process's arguments, and the token is what lets /job run a command.
# POSTs $1 to /job, waiting at most $2 seconds. Sets `code` (HTTP status, 000 when nothing
# answered) and leaves the reply in $reply_file.
job_post() {{
  code=000
  [ -f "$dir/hook-endpoint.sh" ] && [ -f "$dir/cli-token" ] || return 0
  . "$dir/hook-endpoint.sh"
  [ -n "${{CONDUIT_HOOK_PORT:-}}" ] || return 0
  token=$(cat "$dir/cli-token")
  code=$(curl -s -o "$reply_file" -w '%{{http_code}}' -m "$2" -X POST \
    -H "Content-Type: application/json" \
    -K - \
    --data "$1" \
    "http://127.0.0.1:$CONDUIT_HOOK_PORT/job" 2>/dev/null <<CONDUIT_TOKEN
header = "X-Conduit-Token: $token"
CONDUIT_TOKEN
) || true
  [ -n "$code" ] || code=000
}}

# Exits unless the last job_post was answered 2xx.
job_ok() {{
  case "$code" in
    2??) return 0 ;;
    000) echo "conduit: Conduit is not running (jobs run inside it)." >&2; exit 1 ;;
    403) echo "conduit: Conduit refused the CLI token; restart Conduit, or check CONDUIT_DATA_DIR_NAME names the running instance." >&2; exit 1 ;;
    404) echo "conduit: no such job." >&2; exit 1 ;;
    *) echo "conduit: $(cat "$reply_file" 2>/dev/null || echo "Conduit answered HTTP $code")" >&2; exit 1 ;;
  esac
}}

# Waits for job $1 for at most $2 seconds. Sets `job_state` to "exited <code>" or "running".
# Asked in slices so one HTTP request never outlives its own timeout.
job_wait() {{
  left="$2"
  job_state="running"
  while [ "$left" -gt 0 ]; do
    slice="$left"; [ "$slice" -le 50 ] || slice=50
    job_post "{{\"op\":\"wait\",\"id\":\"$(json_esc "$1")\",\"timeout\":$slice}}" $((slice + 10))
    job_ok
    job_state=$(cat "$reply_file")
    [ "$job_state" = "running" ] || return 0
    left=$((left - slice))
  done
}}

job_read() {{
  job_post "{{\"op\":\"read\",\"id\":\"$(json_esc "$1")\",\"lines\":$2}}" 15
  job_ok
  cat "$reply_file"
}}

job_main() {{
  sub="$1"; shift
  data_dir
  reply_file=$(mktemp "${{TMPDIR:-/tmp}}/conduit-job.XXXXXX")
  trap 'rm -f "$reply_file"' EXIT
  case "$sub" in
    run)
      bg=""; job_name=""; timeout=180
      while [ $# -gt 0 ]; do
        case "$1" in
          --bg) bg=1; shift ;;
          --name) [ $# -ge 2 ] || usage; job_name="$2"; shift 2 ;;
          --timeout) [ $# -ge 2 ] || usage; timeout="$2"; shift 2 ;;
          --) shift; break ;;
          -*) echo "conduit: unknown option $1" >&2; usage ;;
          *) break ;;
        esac
      done
      [ $# -gt 0 ] || usage
      is_number "$timeout" || {{ echo "conduit: --timeout takes whole seconds" >&2; exit 2; }}
      # One argument is a shell command as written; several are a program and its
      # arguments, each kept as one word.
      if [ $# -eq 1 ]; then
        command="$1"
      else
        command=""
        for word in "$@"; do command="$command $(sh_quote "$word")"; done
        command="${{command# }}"
      fi
      body="\"op\":\"run\",\"command\":\"$(json_esc "$command")\",\"cwd\":\"$(json_esc "$(pwd -P)")\",\"path\":\"$(json_esc "$PATH")\""
      [ -z "$job_name" ] || body="$body,\"name\":\"$(json_esc "$job_name")\""
      [ -z "${{CONDUIT_SESSION_ID:-}}" ] || body="$body,\"session\":\"$(json_esc "$CONDUIT_SESSION_ID")\""
      job_post "{{$body}}" 15
      job_ok
      id=$(cat "$reply_file")
      if [ -n "$bg" ]; then
        echo "$id"
        exit 0
      fi
      job_wait "$id" "$timeout"
      job_read "$id" 2000
      case "$job_state" in
        "exited "*) exit "${{job_state#exited }}" ;;
        *) echo "[conduit] still running as $id; wait with: conduit wait $id" >&2
           exit 124 ;;
      esac ;;
    wait)
      [ $# -ge 1 ] || usage
      id="$1"; shift
      timeout=180
      while [ $# -gt 0 ]; do
        case "$1" in
          --timeout) [ $# -ge 2 ] || usage; timeout="$2"; shift 2 ;;
          *) usage ;;
        esac
      done
      is_number "$timeout" || {{ echo "conduit: --timeout takes whole seconds" >&2; exit 2; }}
      job_wait "$id" "$timeout"
      case "$job_state" in
        "exited "*) code="${{job_state#exited }}"; echo "$id exited $code"; exit "$code" ;;
        *) echo "$id still running" ; exit 124 ;;
      esac ;;
    read)
      [ $# -ge 1 ] || usage
      id="$1"; shift
      lines=200
      while [ $# -gt 0 ]; do
        case "$1" in
          --lines) [ $# -ge 2 ] || usage; lines="$2"; shift 2 ;;
          *) usage ;;
        esac
      done
      is_number "$lines" || {{ echo "conduit: --lines takes a whole number" >&2; exit 2; }}
      job_read "$id" "$lines"
      exit 0 ;;
    jobs)
      job_post '{{"op":"list"}}' 15
      job_ok
      cat "$reply_file"
      exit 0 ;;
    kill)
      [ $# -eq 1 ] || usage
      job_post "{{\"op\":\"kill\",\"id\":\"$(json_esc "$1")\"}}" 15
      job_ok
      exit 0 ;;
  esac
}}

# ---- report: a program in a Conduit session says what it is doing ----
#
# For wrappers, custom agents, and agents whose own hooks are thin. Outside a Conduit
# session this does nothing and succeeds, so the same script runs anywhere. It never
# fails the caller either: a status report must not be able to break the work it reports.
report_main() {{
  state=""; kind=""; message=""; seq=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --state) [ $# -ge 2 ] || usage; state="$2"; shift 2 ;;
      --kind) [ $# -ge 2 ] || usage; kind="$2"; shift 2 ;;
      --message) [ $# -ge 2 ] || usage; message="$2"; shift 2 ;;
      --seq) [ $# -ge 2 ] || usage; seq="$2"; shift 2 ;;
      *) usage ;;
    esac
  done
  case "$state" in
    working|idle|done|blocked|error) ;;
    *) echo "conduit: --state must be working, idle, blocked or error" >&2; exit 2 ;;
  esac
  [ -z "$seq" ] || is_number "$seq" || {{ echo "conduit: --seq takes a whole number" >&2; exit 2; }}
  [ -n "${{CONDUIT_SESSION_ID:-}}" ] || exit 0
  data_dir
  # The session's own port when it has one: a dev build started from inside the installed
  # app must reach itself, exactly as the hook relays do.
  port="${{CONDUIT_HOOK_PORT:-}}"
  if [ -z "$port" ] && [ -f "$dir/hook-endpoint.sh" ]; then
    . "$dir/hook-endpoint.sh"
    port="${{CONDUIT_HOOK_PORT:-}}"
  fi
  [ -n "$port" ] || exit 0
  body="\"state\":\"$state\""
  [ -z "$kind" ] || body="$body,\"kind\":\"$(json_esc "$kind")\""
  [ -z "$message" ] || body="$body,\"message\":\"$(json_esc "$message")\""
  [ -z "$seq" ] || body="$body,\"seq\":$seq"
  curl -s -o /dev/null -m 2 -X POST -H "Content-Type: application/json" \
    --data "{{$body}}" \
    "http://127.0.0.1:$port/hook?session=$CONDUIT_SESSION_ID&event=report&key=${{CONDUIT_HOOK_KEY:-}}" 2>/dev/null || true
  exit 0
}}

# Conduit Code (npm @conduitcode/cli) installs a command with this same name, so both
# follow one rule and it does not matter which of them PATH finds: the FIRST argument
# decides who answers (contract v{BIN_CONTRACT_VERSION}). Ours: the verbs, the manual, the open form's
# own leading flags, and a path. Everything else is Conduit Code's, and so is no argument
# at all. A verb wins over a folder of the same name.
whose() {{
  case "${{1-}}" in
    run|wait|read|jobs|kill|report) echo app ;;
    {first_flags}) echo app ;;
    ""|-*) echo code ;;
    .|..|"~"|/*|./*|../*|"~"/*) echo app ;;
    *) if [ -d "$1" ]; then echo app; else echo code; fi ;;
  esac
}}
# {HANDOFF_ENV} means the other `conduit` already handed this call to us: answer it here.
if [ -z "${{{HANDOFF_ENV}:-}}" ] && [ "$(whose "$@")" = code ]; then
  if command -v {CODE_BIN} >/dev/null 2>&1; then
    {HANDOFF_ENV}=1
    export {HANDOFF_ENV}
    exec {CODE_BIN} "$@"
  fi
  # Conduit Code is not installed. With no argument, open this folder as this command
  # always did; help is ours to give; anything else has nobody to answer it.
  case "${{1-}}" in
    "") ;;
    -h|--help) usage ;;
    *) echo "conduit: '$1' is a Conduit Code command, and Conduit Code is not installed (npm i -g @conduitcode/cli)" >&2
       exit 127 ;;
  esac
fi

# A subcommand is the FIRST word. A directory with one of these names is still openable
# as `conduit ./run`.
case "${{1:-}}" in
  run|wait|read|jobs|kill) job_main "$@" ;;
  report) shift; report_main "$@" ;;
  --skill)
    # Quoted delimiter: nothing in the manual is expanded.
    cat <<'CONDUIT_SKILL_END'
{SKILL}CONDUIT_SKILL_END
    exit 0 ;;
esac

target=""
agent=""
worktree=""
session_name=""
prompt_file=""
provider=""
model=""
effort=""
options=""
while [ $# -gt 0 ]; do
  case "$1" in
    -a|--agent) [ $# -ge 2 ] || usage; agent="$2"; shift 2 ;;
    --worktree) [ $# -ge 2 ] || usage; worktree="$2"; options=1; shift 2 ;;
    --name) [ $# -ge 2 ] || usage; session_name="$2"; options=1; shift 2 ;;
    --prompt-file) [ $# -ge 2 ] || usage; prompt_file="$2"; options=1; shift 2 ;;
    --provider) [ $# -ge 2 ] || usage; provider="$2"; options=1; shift 2 ;;
    --model) [ $# -ge 2 ] || usage; model="$2"; options=1; shift 2 ;;
    --effort) [ $# -ge 2 ] || usage; effort="$2"; options=1; shift 2 ;;
    -h|--help) usage ;;
    -*) echo "conduit: unknown option $1" >&2; usage ;;
    *) [ -z "$target" ] || usage; target="$1"; shift ;;
  esac
done
# A worktree, a name and a prompt all belong to a new session, and only --agent starts one.
[ -z "$options" ] || [ -n "$agent" ] || usage
# The slug rule Conduit enforces (lowercase letters, digits, single inner hyphens, at most
# 60 chars), checked here so the common mistake is a usage error, not a 400. The class is
# spelled out rather than a-z: a range in a bracket expression is locale-dependent.
if [ -n "$worktree" ]; then
  case "$worktree" in
    -*|*-|*--*|*[!abcdefghijklmnopqrstuvwxyz0123456789-]*) bad_slug=1 ;;
    *) bad_slug="" ;;
  esac
  if [ -n "$bad_slug" ] || [ ${{#worktree}} -gt 60 ]; then
    echo "conduit: invalid --worktree slug: $worktree (use lowercase letters, digits and single hyphens, at most 60 characters)" >&2
    exit 2
  fi
fi
[ -n "$target" ] || target="."
[ -d "$target" ] || {{ echo "conduit: not a directory: $target" >&2; exit 1; }}
# Resolve symlinks so a checkout reached through a link is not added twice.
# CDPATH unset so `cd` neither searches elsewhere nor prints; `--` so a leading `-` is a name.
path=$(CDPATH= cd -- "$target" && pwd -P)

prompt_abs=""
if [ -n "$prompt_file" ]; then
  [ -f "$prompt_file" ] || {{ echo "conduit: not a file: $prompt_file" >&2; exit 1; }}
  # Conduit reads the file itself and only accepts an absolute path.
  prompt_dir=$(CDPATH= cd -- "$(dirname -- "$prompt_file")" && pwd -P)
  prompt_abs="${{prompt_dir%/}}/$(basename -- "$prompt_file")"
fi

if [ -n "$worktree" ] && [ "$(git -C "$path" rev-parse --is-inside-work-tree 2>/dev/null || true)" != "true" ]; then
  echo "conduit: $path is not a git work tree; opening without a worktree" >&2
  worktree=""
fi

name="${{CONDUIT_DATA_DIR_NAME:-ConduitTauri}}"
case "$(uname -s)" in
  Darwin) base="$HOME/Library/Application Support" ;;
  *) base="${{XDG_DATA_HOME:-$HOME/.local/share}}" ;;
esac
dir="$base/$name"

body="\"path\":\"$(json_esc "$path")\""
[ -z "$agent" ] || body="$body,\"agent\":\"$(json_esc "$agent")\""
[ -z "$worktree" ] || body="$body,\"worktree\":\"$(json_esc "$worktree")\""
[ -z "$session_name" ] || body="$body,\"name\":\"$(json_esc "$session_name")\""
[ -z "$prompt_abs" ] || body="$body,\"prompt_file\":\"$(json_esc "$prompt_abs")\""
[ -z "$provider" ] || body="$body,\"provider\":\"$(json_esc "$provider")\""
[ -z "$model" ] || body="$body,\"model\":\"$(json_esc "$model")\""
[ -z "$effort" ] || body="$body,\"effort\":\"$(json_esc "$effort")\""
body="{{$body}}"

# Sets `code` to the HTTP status of one POST, or 000 when nothing answered (no published
# port or token yet, or the connection failed). Without -f curl exits 0 on a 4xx, so the
# status, not the exit code, is what tells "not running" apart from "refused".
post() {{
  code=000
  [ -f "$dir/hook-endpoint.sh" ] || return 0
  [ -f "$dir/cli-token" ] || return 0
  # One KEY=value line, sourced not executed — the contract hooks.rs writes it under.
  . "$dir/hook-endpoint.sh"
  [ -n "${{CONDUIT_HOOK_PORT:-}}" ] || return 0
  token=$(cat "$dir/cli-token")
  code=$(curl -s -o /dev/null -w '%{{http_code}}' -m 5 -X POST \
    -H "Content-Type: application/json" \
    -K - \
    --data "$body" \
    "http://127.0.0.1:$CONDUIT_HOOK_PORT/open" 2>/dev/null <<CONDUIT_TOKEN
header = "X-Conduit-Token: $token"
CONDUIT_TOKEN
) || true
  [ -n "$code" ] || code=000
}}

# Exits for every answer a running Conduit gave. Returns 1 only when nothing answered,
# which is the one case a cold start can fix: retrying a refusal would only turn a clear
# error into "did not come up in time" fifteen seconds later.
answered() {{
  case "$code" in
    000) return 1 ;;
    2??) exit 0 ;;
    400) echo "conduit: Conduit rejected the request (check --worktree slug; the prompt file must be UTF-8 and at most 64 KB)" >&2
         exit 2 ;;
    403) echo "conduit: Conduit refused the CLI token; restart Conduit, or check CONDUIT_DATA_DIR_NAME names the running instance." >&2
         exit 1 ;;
    *) echo "conduit: Conduit answered HTTP $code." >&2
       exit 1 ;;
  esac
}}

cold_start() {{
  if [ -n "${{CONDUIT_DATA_DIR_NAME:-}}" ]; then
    echo "conduit: no Conduit answering for CONDUIT_DATA_DIR_NAME=$CONDUIT_DATA_DIR_NAME." >&2
    echo "conduit: start it with 'CONDUIT_DATA_DIR_NAME=$CONDUIT_DATA_DIR_NAME pnpm tauri dev'." >&2
    exit 1
  fi
  case "$(uname -s)" in
    Darwin) open -b com.conduit.tauri >/dev/null 2>&1 || {{
              echo "conduit: could not launch Conduit." >&2; exit 1; }} ;;
    *) echo "conduit: Conduit is not running, and this platform has no bundle to launch." >&2
       exit 1 ;;
  esac
  n=0
  while [ $n -lt 30 ]; do
    # Re-read every attempt: the port is only published once the server binds.
    post
    answered || true
    n=$((n + 1))
    sleep 0.5
  done
  echo "conduit: Conduit did not come up in time." >&2
  exit 1
}}

post
answered || cold_start
"##
    )
}

/// cmd cannot escape a double quote, `%` or `!` in an argument reliably, so the name
/// refuses them (exit 2) instead of sending a mangled one. Arguments are parsed with
/// delayed expansion OFF so a `!` survives long enough to be seen and refused.
///
/// Backslashes in JSON values are doubled. The body is written to a temp file and sent
/// with `--data-binary @file`, because curl.exe's MSVCRT argv parser rewrites
/// backslashes that precede a double quote, so a value ending in `\` (a drive root, a
/// name) would lose its closing quote if the body went on the command line.
pub fn shim_cmd() -> String {
    let first_flags = APP_FIRST_FLAGS.join(" ");
    format!(
        r##"@echo off
rem {SHIM_MARKER} — generated by Conduit. Do not edit; reinstall from Settings.
setlocal disabledelayedexpansion

rem Conduit Code (npm @conduitcode/cli) installs a command with this same name, so both
rem follow one rule: the FIRST argument decides who answers (contract v{BIN_CONTRACT_VERSION}). Ours: the
rem verbs, the open form's own leading flags, and a path. Everything else is Conduit
rem Code's, and so is no argument at all. {HANDOFF_ENV} means the other `conduit`
rem already handed this call to us.
if defined {HANDOFF_ENV} goto own
if "%~1"=="" goto code_bare
for %%V in (run wait read jobs kill report {first_flags}) do if /i "%~1"=="%%V" goto own
set "first=%~1"
if "%first:~0,1%"=="-" goto code
if exist "%~1\" goto own
if "%first%"=="." goto own
if "%first%"==".." goto own
if "%first%"=="~" goto own
if "%first:~0,1%"=="/" goto own
if "%first:~0,1%"=="\" goto own
if "%first:~0,2%"=="./" goto own
if "%first:~0,2%"==".\" goto own
if "%first:~0,2%"=="~/" goto own
if "%first:~0,2%"=="~\" goto own
if "%first:~0,3%"=="../" goto own
if "%first:~0,3%"=="..\" goto own
if "%first:~1,1%"==":" goto own
:code
where {CODE_BIN} >nul 2>&1
if errorlevel 1 goto no_code
set "{HANDOFF_ENV}=1"
call {CODE_BIN} %*
exit /b %errorlevel%
:code_bare
rem Without Conduit Code, no argument opens this folder, as this command always did.
where {CODE_BIN} >nul 2>&1
if errorlevel 1 goto own
set "{HANDOFF_ENV}=1"
call {CODE_BIN}
exit /b %errorlevel%
:no_code
if /i "%~1"=="-h" goto usage
if /i "%~1"=="--help" goto usage
echo conduit: that is a Conduit Code command, and Conduit Code is not installed (npm i -g @conduitcode/cli) 1>&2
exit /b 127
:own

rem Jobs are not in the Windows shim yet. Refuse by name: falling through would try to
rem open a folder called "run".
if /i "%~1"=="run" goto no_jobs
if /i "%~1"=="wait" goto no_jobs
if /i "%~1"=="read" goto no_jobs
if /i "%~1"=="jobs" goto no_jobs
if /i "%~1"=="kill" goto no_jobs
if /i "%~1"=="report" goto no_jobs

set "target="
set "agent="
set "worktree="
set "sname="
set "prompt_file="
set "options="
set "provider="
set "model="
set "effort="
:parse
if "%~1"=="" goto parsed
if /i "%~1"=="-a" (set "agent=%~2" & shift & shift & goto parse)
if /i "%~1"=="--agent" (set "agent=%~2" & shift & shift & goto parse)
if /i "%~1"=="--worktree" (set "worktree=%~2" & set "options=1" & shift & shift & goto parse)
if /i "%~1"=="--name" (set "sname=%~2" & set "options=1" & shift & shift & goto parse)
if /i "%~1"=="--prompt-file" (set "prompt_file=%~2" & set "options=1" & shift & shift & goto parse)
if /i "%~1"=="--provider" (set "provider=%~2" & set "options=1" & shift & shift & goto parse)
if /i "%~1"=="--model" (set "model=%~2" & set "options=1" & shift & shift & goto parse)
if /i "%~1"=="--effort" (set "effort=%~2" & set "options=1" & shift & shift & goto parse)
if /i "%~1"=="-h" goto usage
if /i "%~1"=="--help" goto usage
set "target=%~1"
shift
goto parse
:usage
echo usage: conduit ^<path^> [--agent ^<id^>] [--worktree ^<slug^>] [--name ^<text^>] [--prompt-file ^<file^>] [--provider ^<p^>] [--model ^<m^>] [--effort ^<e^>] 1>&2
exit /b 2
:no_jobs
echo conduit: run, wait, read, jobs, kill and report are not available in conduit.cmd yet 1>&2
exit /b 2
:bad_name
echo conduit: in conduit.cmd --name cannot contain double quotes, percent signs or exclamation marks 1>&2
exit /b 2
:bad_slug
rem The value is not echoed: it failed the check, so it may hold & or |.
echo conduit: invalid --worktree slug (use lowercase letters, digits and single hyphens, at most 60 characters) 1>&2
exit /b 2
:parsed
if defined options if not defined agent goto usage

rem The slug rule Conduit enforces, checked here so the common mistake is a usage error,
rem not a 400. `set` prints the variable without expanding its value into a command, so
rem a hostile slug cannot run anything; findstr is case-sensitive and the class is
rem spelled out because its ranges are collation-ordered, not ASCII.
if not defined worktree goto slug_ok
set "cslug=%worktree%"
set cslug | findstr /r /x /c:"cslug=[abcdefghijklmnopqrstuvwxyz0123456789][abcdefghijklmnopqrstuvwxyz0123456789-]*" >nul 2>&1
if errorlevel 1 goto bad_slug
setlocal enabledelayedexpansion
if not "!cslug:--=!"=="!cslug!" goto bad_slug
if "!cslug:~-1!"=="-" goto bad_slug
if not "!cslug:~60!"=="" goto bad_slug
endlocal
:slug_ok

if not defined sname goto name_ok
set "sname_nq=%sname:"=%"
setlocal enabledelayedexpansion
if not "!sname_nq!"=="!sname!" goto bad_name
endlocal
set "sname_nb=%sname:!=%"
setlocal enabledelayedexpansion
if not "!sname_nb!"=="!sname!" goto bad_name
if not "!sname:%%=!"=="!sname!" goto bad_name
endlocal
:name_ok

if "%target%"=="" set "target=."
rem A path is only ever expanded inside double quotes and never inside a ( ) block: a
rem `)` in it (`D:\app (v2)`) closes a block early, and an unquoted `&` runs its tail.
if not exist "%target%\" goto bad_target
for %%I in ("%target%") do set "path_abs=%%~fI"

set "prompt_abs="
if not defined prompt_file goto prompt_ok
if not exist "%prompt_file%" goto bad_prompt
if exist "%prompt_file%\" goto bad_prompt
for %%I in ("%prompt_file%") do set "prompt_abs=%%~fI"
goto prompt_ok
:bad_prompt
echo conduit: not a file: "%prompt_file%" 1>&2
exit /b 1
:bad_target
echo conduit: not a directory: "%target%" 1>&2
exit /b 1
:prompt_ok

if not defined worktree goto worktree_ok
git -C "%path_abs%" rev-parse --show-toplevel >nul 2>&1
if not errorlevel 1 goto worktree_ok
echo conduit: "%path_abs%" is not a git work tree; opening without a worktree 1>&2
set "worktree="
:worktree_ok

setlocal enabledelayedexpansion

rem dirs::data_dir() is the ROAMING app data folder on Windows, not Local.
set "name=%CONDUIT_DATA_DIR_NAME%"
if "%name%"=="" set "name=ConduitTauri"
set "dir=%APPDATA%\%name%"

set "port="
if exist "%dir%\hook-endpoint.sh" (
  for /f "usebackq tokens=2 delims==" %%a in ("%dir%\hook-endpoint.sh") do set "port=%%a"
)
set "token="
if exist "%dir%\cli-token" (
  for /f "usebackq delims=" %%a in ("%dir%\cli-token") do set "token=%%a"
)

set "esc=!path_abs:\=\\!"
set "body="path":"!esc!""
if defined agent set "body=!body!,"agent":"!agent!""
if defined worktree set "body=!body!,"worktree":"!worktree!""
if not defined sname goto body_name_done
set "esc=!sname:\=\\!"
set "esc=!esc:{TAB}=\t!"
set "body=!body!,"name":"!esc!""
:body_name_done
if not defined prompt_abs goto body_prompt_done
set "esc=!prompt_abs:\=\\!"
set "body=!body!,"prompt_file":"!esc!""
:body_prompt_done
if defined provider set "body=!body!,"provider":"!provider!""
if defined model set "body=!body!,"model":"!model!""
if defined effort set "body=!body!,"effort":"!effort!""
set "body={{!body!}}"

rem The body goes through a file, never argv: curl.exe splits its command line with
rem MSVCRT rules, which rewrite backslashes that precede a double quote.
rem The file lives in a directory CLAIMED with mkdir, which fails when the name exists.
rem %RANDOM% is seeded from the clock in whole seconds, so two shims started in the same
rem second draw the same numbers: a bare name made them share one file, each posting
rem the other's body or finding it deleted. The loser of the mkdir draws again.
set "tries=0"
:claim
set /a tries+=1
if !tries! gtr 50 goto no_temp
set "bodydir=%TEMP%\conduit-open-!RANDOM!!RANDOM!!RANDOM!"
mkdir "!bodydir!" 2>NUL || goto claim
set "bodyfile=!bodydir!\body.json"
>"!bodyfile!" echo(!body!

rem The body is in the console's codepage, not UTF-8 (cmd passed the arguments in it
rem already, so switching to 65001 here cannot recover them). Conduit decodes with the
rem number sent below. `chcp` prints e.g. "Active code page: 850." in the user's language.
set "cp="
for /f "tokens=2 delims=:" %%c in ('chcp') do set "cp=%%c"
for %%n in (!cp!) do set "cp=%%n"
if defined cp set "cp=!cp:.=!"

rem The status, not curl's exit code, tells "not running" (000) from "refused": without -f
rem curl exits 0 on a 4xx, and a refusal must not read as Conduit being absent.
set "code=000"
if "!port!"=="" goto posted
if "!token!"=="" goto posted
for /f "delims=" %%c in ('curl.exe -s -o NUL -w "%%{{http_code}}" -m 5 -X POST -H "Content-Type: application/json" -H "X-Conduit-Token: !token!" -H "X-Conduit-Codepage: !cp!" --data-binary "@!bodyfile!" "http://127.0.0.1:!port!/open" 2^>NUL') do set "code=%%c"
:posted
rd /s /q "!bodydir!" >nul 2>&1
if "!code!"=="" set "code=000"
if "!code:~0,1!"=="2" exit /b 0
if "!code!"=="400" goto rejected
if "!code!"=="403" goto refused
if not "!code!"=="000" goto http_error

if not "%CONDUIT_DATA_DIR_NAME%"=="" (
  echo conduit: no Conduit answering for CONDUIT_DATA_DIR_NAME=%CONDUIT_DATA_DIR_NAME%. 1>&2
  exit /b 1
)
echo conduit: Conduit is not running. Start it and try again. 1>&2
exit /b 1
:rejected
echo conduit: Conduit rejected the request (check --worktree slug; the prompt file must be UTF-8 and at most 64 KB) 1>&2
exit /b 2
:refused
echo conduit: Conduit refused the CLI token; restart Conduit, or check CONDUIT_DATA_DIR_NAME names the running instance. 1>&2
exit /b 1
:http_error
echo conduit: Conduit answered HTTP !code!. 1>&2
exit /b 1
:no_temp
echo conduit: could not create a temporary file in "%TEMP%" 1>&2
exit /b 1
"##,
        TAB = '\t'
    )
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ShimStatus {
    pub installed: bool,
    /// Absolute path of the installed shim, when installed.
    pub path: Option<String>,
    /// The directory it went into -- shown so the user can add it to PATH if needed.
    pub dir: Option<String>,
    /// Whether `dir` is already on this process's PATH.
    pub on_path: bool,
    /// Installed, but by an older Conduit: the shim lacks flags this version accepts.
    pub outdated: bool,
}

/// Only the Unix install ladder needs this — on Windows the target is always under
/// `%LOCALAPPDATA%`. Without the cfg it is dead code on the Windows leg, and clippy
/// there runs with `-D warnings`.
#[cfg(not(windows))]
fn dir_writable(dir: &Path) -> bool {
    if !dir.is_dir() {
        return false;
    }
    let probe = dir.join(".conduit-write-probe");
    match fs::File::create(&probe) {
        Ok(_) => {
            let _ = fs::remove_file(&probe);
            true
        }
        Err(_) => false,
    }
}

/// Whether the shim belongs in `/usr/local/bin`: writable, and the `conduit` there (if
/// any) is ours. npm's global bin directory is `/usr/local/bin` on some machines, and
/// Conduit Code's own `conduit` then sits at that path -- a file `install` rightly
/// refuses to replace, which used to leave the app with no way to install its command at
/// all. `~/.local/bin` is where Conduit Code looks next.
#[cfg(not(windows))]
fn use_shared_dir(writable: bool, file_exists: bool, file_text: Option<&str>) -> bool {
    writable && (!file_exists || file_text.is_some_and(is_ours))
}

/// Where the shim goes. `/usr/local/bin` when it exists and is writable, else
/// `~/.local/bin`. `/usr/local/bin` does NOT exist on a clean macOS, and assuming it
/// does fails on exactly the machines least able to debug it.
pub fn install_dir() -> PathBuf {
    #[cfg(windows)]
    {
        let base = std::env::var("LOCALAPPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|_| dirs::data_local_dir().unwrap_or_else(std::env::temp_dir));
        base.join("Conduit").join("bin")
    }
    #[cfg(not(windows))]
    {
        // The GUI harness installs and REMOVES the command as part of its specs. On a
        // developer's computer that was their real `conduit`: a run left them without
        // one. Only a build with the harness's own feature reads this, so a shipped app
        // has no such switch.
        #[cfg(feature = "wdio")]
        if let Some(dir) = std::env::var_os("CONDUIT_E2E_CLI_DIR").filter(|d| !d.is_empty()) {
            return PathBuf::from(dir);
        }
        let usr = PathBuf::from("/usr/local/bin");
        let there = fs::read_to_string(usr.join(shim_file_name())).ok();
        if use_shared_dir(
            dir_writable(&usr),
            usr.join(shim_file_name()).exists(),
            there.as_deref(),
        ) {
            usr
        } else {
            dirs::home_dir()
                .unwrap_or_else(std::env::temp_dir)
                .join(".local")
                .join("bin")
        }
    }
}

fn dir_on_path(dir: &Path) -> bool {
    std::env::var_os("PATH")
        .map(|p| std::env::split_paths(&p).any(|e| e == dir))
        .unwrap_or(false)
}

pub fn status_in(dir: &Path) -> ShimStatus {
    let file = dir.join(shim_file_name());
    let text = fs::read_to_string(&file).unwrap_or_default();
    let ours = is_ours(&text);
    ShimStatus {
        installed: ours,
        path: ours.then(|| file.to_string_lossy().into_owned()),
        dir: Some(dir.to_string_lossy().into_owned()),
        on_path: dir_on_path(dir),
        outdated: ours && !text.contains(SHIM_MARKER),
    }
}

pub fn status() -> ShimStatus {
    status_in(&install_dir())
}

pub fn install_in(dir: &Path) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| format!("could not create {}: {e}", dir.display()))?;
    let file = dir.join(shim_file_name());
    // Refuse to clobber something we did not write -- same rule as remove.
    if let Ok(existing) = fs::read_to_string(&file) {
        if !is_ours(&existing) {
            return Err(format!(
                "{} already exists and was not written by Conduit",
                file.display()
            ));
        }
    }
    fs::write(&file, shim_text())
        .map_err(|e| format!("could not write {}: {e}", file.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&file, fs::Permissions::from_mode(0o755))
            .map_err(|e| format!("could not make {} executable: {e}", file.display()))?;
    }
    Ok(())
}

pub fn remove_in(dir: &Path) -> Result<(), String> {
    let file = dir.join(shim_file_name());
    match fs::read_to_string(&file) {
        Ok(t) if is_ours(&t) => {
            fs::remove_file(&file).map_err(|e| format!("could not remove {}: {e}", file.display()))
        }
        Ok(_) => Err(format!(
            "{} was not written by Conduit; leaving it alone",
            file.display()
        )),
        Err(_) => Ok(()),
    }
}

pub fn install() -> Result<ShimStatus, String> {
    let dir = install_dir();
    install_in(&dir)?;
    Ok(status_in(&dir))
}

pub fn remove() -> Result<ShimStatus, String> {
    let dir = install_dir();
    remove_in(&dir)?;
    Ok(status_in(&dir))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_shim_carries_the_marker_so_remove_never_deletes_a_strangers_binary() {
        assert!(shim_sh().contains(SHIM_MARKER));
        assert!(shim_cmd().contains(SHIM_MARKER));
    }

    #[test]
    fn sh_shim_resolves_the_data_dir_exactly_as_store_data_dir_does() {
        let s = shim_sh();
        assert!(s.contains("${CONDUIT_DATA_DIR_NAME:-ConduitTauri}"));
        assert!(
            s.contains("Library/Application Support"),
            "macOS base missing"
        );
        assert!(s.contains("XDG_DATA_HOME"), "Linux base missing");
    }

    #[test]
    fn cmd_shim_uses_appdata_because_dirs_data_dir_is_roaming_on_windows() {
        let s = shim_cmd();
        assert!(s.contains("%APPDATA%"));
        assert!(
            !s.contains("%LOCALAPPDATA%\\ConduitTauri"),
            "wrong roaming/local root"
        );
    }

    #[test]
    fn shims_read_the_published_port_and_the_token() {
        for s in [shim_sh(), shim_cmd()] {
            assert!(s.contains("hook-endpoint.sh"), "port discovery missing");
            assert!(s.contains("cli-token"), "token read missing");
            assert!(s.contains("X-Conduit-Token"), "token header missing");
            assert!(s.contains("/open"), "route missing");
        }
    }

    /// A dev build is started from a terminal by `pnpm tauri dev`; there is no bundle to
    /// launch. Cold-launching the INSTALLED app there is the state.json clobber
    /// CLAUDE.md warns about, so an explicit data dir must fail instead.
    #[test]
    fn sh_shim_refuses_to_cold_launch_when_a_dev_data_dir_is_named() {
        let s = shim_sh();
        let cold = s.split("cold_start()").nth(1).expect("cold_start missing");
        let guard = cold
            .find("CONDUIT_DATA_DIR_NAME")
            .expect("dev guard missing");
        let launch = cold.find("open -b").expect("bundle launch missing");
        assert!(
            guard < launch,
            "the dev guard must precede the bundle launch"
        );
    }

    #[test]
    fn sh_shim_escapes_the_path_into_json() {
        // A directory may legitimately contain a quote or a backslash.
        let s = shim_sh();
        assert!(s.contains(r#"json_esc "$path""#), "path not escaped");
        assert!(
            s.contains(r#"m["\\"] = "\\\\""#),
            "backslash escape missing"
        );
    }

    #[test]
    fn windows_shim_text_uses_crlf_line_endings() {
        if cfg!(windows) {
            let t = shim_text();
            assert!(t.contains("\r\n"));
            assert!(!t.replace("\r\n", "").contains('\n'), "a bare LF is left");
        }
    }

    #[test]
    fn shim_text_matches_the_platform() {
        #[cfg(windows)]
        {
            assert_eq!(shim_file_name(), "conduit.cmd");
            assert!(shim_text().contains("%APPDATA%"));
        }
        #[cfg(not(windows))]
        {
            assert_eq!(shim_file_name(), "conduit");
            assert!(shim_text().starts_with("#!/bin/sh"));
        }
    }

    fn tmp() -> PathBuf {
        let d = std::env::temp_dir().join(format!("conduit-shim-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn install_writes_the_shim_and_reports_it() {
        let dir = tmp();
        install_in(&dir).unwrap();
        let file = dir.join(shim_file_name());
        assert!(fs::read_to_string(&file).unwrap().contains(SHIM_MARKER));
        assert!(status_in(&dir).installed);
        fs::remove_dir_all(&dir).ok();
    }

    #[cfg(unix)]
    #[test]
    fn installed_shim_is_executable() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tmp();
        install_in(&dir).unwrap();
        let mode = fs::metadata(dir.join(shim_file_name()))
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o755);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn install_is_idempotent_and_rewrites_stale_text() {
        let dir = tmp();
        fs::write(
            dir.join(shim_file_name()),
            format!("#!/bin/sh\n# {SHIM_MARKER}\nexit 9\n"),
        )
        .unwrap();
        install_in(&dir).unwrap();
        assert!(fs::read_to_string(dir.join(shim_file_name()))
            .unwrap()
            .contains("/open"));
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn remove_deletes_our_shim() {
        let dir = tmp();
        install_in(&dir).unwrap();
        remove_in(&dir).unwrap();
        assert!(!status_in(&dir).installed);
        fs::remove_dir_all(&dir).ok();
    }

    /// The whole reason the marker exists.
    #[test]
    fn remove_refuses_a_file_we_did_not_write() {
        let dir = tmp();
        let file = dir.join(shim_file_name());
        fs::write(&file, "#!/bin/sh\necho someone elses conduit\n").unwrap();
        assert!(remove_in(&dir).is_err());
        assert!(file.exists(), "must not delete a stranger's binary");
        fs::remove_dir_all(&dir).ok();
    }

    /// serde_json parses `/open` strictly: a bare `\` turns `C:\Users` into a 400 and
    /// `C:\new` into a newline. Every value is escaped `\` -> `\\`, and the body reaches
    /// curl.exe through a file, so MSVCRT argv parsing never sees a trailing `\` + quote.
    #[test]
    fn cmd_shim_escapes_backslashes_and_sends_the_body_from_a_file() {
        let s = shim_cmd();
        for v in ["path_abs", "sname", "prompt_abs"] {
            let doubled = format!("!{v}:\\=\\\\!");
            assert!(s.contains(&doubled), "{v} backslashes not doubled");
        }
        assert!(
            s.contains("--data-binary \"@!bodyfile!\""),
            "body not sent from a file"
        );
        assert!(
            !s.contains("--data \"!body!\""),
            "body must not go through argv"
        );
        assert!(
            s.contains("rd /s /q \"!bodydir!\""),
            "temp body file not deleted"
        );
        // Two shims started in the same second draw the same %RANDOM%; the body's directory
        // must be claimed (mkdir fails on a taken name) rather than assumed unique.
        assert!(
            s.contains("mkdir \"!bodydir!\" 2>NUL || goto claim"),
            "temp body path not claimed atomically"
        );
    }

    /// `curl -f` folds a 400 into the same failure as "nothing listening", which sent a
    /// refusal down the cold-start path. Both shims read the status instead.
    #[test]
    fn shims_branch_on_the_http_status_not_curls_exit_code() {
        for s in [shim_sh(), shim_cmd()] {
            assert!(s.contains("%{http_code}"), "status not captured");
            assert!(!s.contains("curl -sf") && !s.contains("curl.exe -sf"));
            assert!(s.contains("Conduit rejected the request"), "400 message");
            assert!(s.contains("refused the CLI token"), "403 message");
            assert!(s.contains("invalid --worktree slug"), "slug check");
        }
        // Only "nothing answered" may cold start.
        let sh = shim_sh();
        assert!(sh.contains("000) return 1 ;;"));
        assert!(sh.trim_end().ends_with("answered || cold_start"));
    }

    #[test]
    fn the_first_argument_rule_names_every_verb_and_only_the_agreed_flags() {
        // The verbs come from the shim's own dispatch, so a new one cannot be added
        // without also being claimed from Conduit Code.
        let verbs = dispatched_subcommands().join("|");
        assert_eq!(verbs, "run|wait|read|jobs|kill|report");
        let sh = shim_sh();
        assert!(sh.contains(&format!("{verbs}) echo app ;;")), "POSIX verbs");
        assert!(
            sh.contains(
                "--skill|-a|--agent|--worktree|--name|--prompt-file|--provider) echo app ;;"
            ),
            "POSIX leading flags"
        );
        let cmd = shim_cmd();
        assert!(
            cmd.contains("(run wait read jobs kill report --skill -a --agent --worktree --name --prompt-file --provider)"),
            "Windows list"
        );
        // Both products have these two; leading a call they are Conduit Code's.
        for shared in ["--model", "--effort"] {
            assert!(!APP_FIRST_FLAGS.contains(&shared), "{shared}");
        }
        assert_eq!(BIN_CONTRACT_VERSION, 1);
    }

    #[test]
    fn a_handoff_names_conduit_code_and_marks_the_call() {
        let sh = shim_sh();
        assert!(sh.contains("exec conduit-code \"$@\""));
        assert!(sh.contains("export CONDUIT_BIN_HANDOFF"));
        assert!(sh.contains("[ -z \"${CONDUIT_BIN_HANDOFF:-}\" ]"));
        let cmd = shim_cmd();
        assert!(cmd.contains("if defined CONDUIT_BIN_HANDOFF goto own"));
        assert!(cmd.contains("call conduit-code %*"));
        // Every label the Windows dispatch jumps to exists.
        for label in [":own", ":code", ":code_bare", ":no_code", ":usage"] {
            assert!(cmd.lines().any(|l| l.trim() == label), "{label}");
        }
    }

    #[cfg(not(windows))]
    #[test]
    fn the_shared_directory_is_used_only_when_its_conduit_is_ours_or_absent() {
        let ours = format!("#!/bin/sh\n# {SHIM_MARKER}\n");
        assert!(use_shared_dir(true, false, None));
        assert!(use_shared_dir(true, true, Some(&ours)));
        assert!(use_shared_dir(true, true, Some("# conduit-cli-shim-v2")));
        // Conduit Code's own `conduit` (an npm launcher), or a file we cannot read.
        assert!(!use_shared_dir(true, true, Some("#!/usr/bin/env node\n")));
        assert!(!use_shared_dir(true, true, None));
        assert!(!use_shared_dir(false, false, None));
    }

    /// Every `conduit <subcommand>` the POSIX shim dispatches on, read from its own
    /// `case` line -- so adding a subcommand without teaching it fails here.
    fn dispatched_subcommands() -> Vec<String> {
        let sh = shim_sh();
        let mut found = Vec::new();
        for line in sh.lines().map(str::trim) {
            if let Some(names) = line.strip_suffix(") job_main \"$@\" ;;") {
                found.extend(names.split('|').map(str::to_string));
            } else if line.starts_with("report) shift; report_main") {
                found.push("report".into());
            }
        }
        found
    }

    #[test]
    fn the_skill_teaches_every_subcommand_the_shim_accepts() {
        let subs = dispatched_subcommands();
        assert_eq!(subs, ["run", "wait", "read", "jobs", "kill", "report"]);
        for sub in &subs {
            assert!(
                SKILL.contains(&format!("conduit {sub}")),
                "`conduit {sub}` works but the manual never mentions it"
            );
        }
    }

    #[test]
    fn the_skill_teaches_nothing_the_shim_does_not_accept() {
        let subs = dispatched_subcommands();
        let sh = shim_sh();
        // Every `conduit <word>` in the manual is a subcommand, a path, or a flag.
        for line in SKILL.lines() {
            let mut rest = line;
            while let Some(at) = rest.find("conduit ") {
                rest = &rest[at + 8..];
                let word: String = rest
                    .chars()
                    .take_while(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '.')
                    .collect();
                let ok =
                    word.is_empty() || word == "." || word.starts_with('-') || subs.contains(&word);
                assert!(
                    ok,
                    "the manual shows `conduit {word}`, which the shim would treat as a path"
                );
            }
        }
        // And every flag it names is one the shim parses.
        for flag in [
            "--bg",
            "--name",
            "--timeout",
            "--lines",
            "--state",
            "--kind",
            "--message",
            "--seq",
            "--agent",
            "--worktree",
            "--prompt-file",
            "--provider",
            "--model",
            "--effort",
        ] {
            assert!(SKILL.contains(flag), "{flag} is not in the manual");
            assert!(
                sh.contains(&format!("{flag})")),
                "{flag} is taught but not parsed"
            );
        }
    }

    #[test]
    fn the_skill_states_the_limits_the_engine_enforces() {
        // Numbers an agent will act on: they must be the real ones.
        assert!(SKILL.contains("At most 16 jobs"));
        assert_eq!(crate::jobs::MAX_RUNNING, 16);
        assert!(SKILL.contains("256 KB"));
        assert_eq!(crate::jobs::OUTPUT_CAP, 256 * 1024);
        assert!(SKILL.contains("default 180"));
        assert!(shim_sh().contains("timeout=180"));
        assert!(SKILL.contains("at most 64 KB"));
        assert_eq!(crate::cli_open::MAX_PROMPT_BYTES, 65_536);
    }

    #[test]
    fn the_skill_survives_being_embedded_in_the_shim() {
        // It sits in a quoted here-document: the end marker must not appear inside it, and
        // it must end with a newline so the marker starts its own line.
        assert!(!SKILL.contains("CONDUIT_SKILL_END"));
        assert!(SKILL.ends_with('\n'));
        assert!(shim_sh().contains(SKILL));
    }

    #[test]
    fn shims_carry_the_current_marker_and_new_flags() {
        for t in [shim_sh(), shim_cmd()] {
            assert!(t.contains(SHIM_MARKER));
            assert!(t.contains("conduit-cli-shim-v6"));
            for f in ["--worktree", "--name", "--prompt-file"] {
                assert!(t.contains(f), "{f}");
            }
        }
    }

    /// The marker has been bumped six times and the v5 -> v6 bump forgot to add v5 here.
    /// A shim with an unlisted marker reads as someone else's file: Settings says "not
    /// installed", and install and remove both refuse to touch it, for good.
    #[test]
    fn every_marker_below_the_current_one_is_a_legacy_marker() {
        let current: u32 = SHIM_MARKER
            .rsplit_once("-v")
            .and_then(|(_, n)| n.parse().ok())
            .expect("the marker ends in -v<number>");
        let prefix = SHIM_MARKER.rsplit_once("-v").unwrap().0;
        for n in 1..current {
            let marker = format!("{prefix}-v{n}");
            assert!(
                LEGACY_MARKERS.contains(&marker.as_str()),
                "{marker} is missing from LEGACY_MARKERS"
            );
            assert!(is_ours(&format!("#!/bin/sh\n# {marker}\n")));
        }
        assert_eq!(LEGACY_MARKERS.len() as u32, current - 1);
    }

    #[test]
    fn a_v1_shim_reads_as_installed_but_outdated_and_can_be_replaced_or_removed() {
        let dir = tmp();
        let file = dir.join(shim_file_name());
        let v1 = "#!/bin/sh\n# conduit-cli-shim-v1\nexit 9\n";

        fs::write(&file, v1).unwrap();
        let s = status_in(&dir);
        assert!(s.installed && s.outdated, "{s:?}");

        install_in(&dir).unwrap();
        let s = status_in(&dir);
        assert!(s.installed && !s.outdated, "{s:?}");

        fs::write(&file, v1).unwrap();
        remove_in(&dir).unwrap();
        assert!(!file.exists());

        fs::write(&file, "#!/bin/sh\necho someone elses conduit\n").unwrap();
        assert!(install_in(&dir).is_err());
        assert!(remove_in(&dir).is_err());
        assert!(file.exists());
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn status_reports_absent_cleanly() {
        let dir = tmp();
        let s = status_in(&dir);
        assert!(!s.installed);
        assert_eq!(s.path, None);
        fs::remove_dir_all(&dir).ok();
    }

    /// The embedded WebDriver provider works by running a WebDriver server INSIDE the
    /// app. That must never exist in a shipped binary, and "we simply will not pass the
    /// flag" is a convention -- a convention guarding a remote-control surface should be
    /// a check.
    #[test]
    fn the_release_workflow_never_enables_the_wdio_feature() {
        let release = include_str!("../../.github/workflows/release.yml");
        assert!(
            !release.contains("--features"),
            "release.yml must not pass any cargo feature; the wdio plugin would ship"
        );
        assert!(
            !release.contains("wdio"),
            "release.yml must not mention wdio (neither the feature nor its config override)"
        );
    }

    /// And the gate must be the FEATURE, not `debug_assertions`: the harness launches a
    /// bundled app, and bundling goes through a release profile where debug_assertions is
    /// off -- the plugin would be missing from the very binary under test.
    #[test]
    fn the_wdio_plugin_is_gated_on_the_feature() {
        let lib = include_str!("lib.rs");
        assert!(
            lib.contains("#[cfg(feature = \"wdio\")]"),
            "feature gate missing"
        );
        assert!(
            lib.contains("tauri_plugin_wdio_webdriver::init()"),
            "plugin registration missing"
        );
        let cargo = include_str!("../Cargo.toml");
        assert!(cargo.contains("[features]"), "features section missing");
        assert!(cargo.contains("wdio = [\"dep:tauri-plugin-wdio-webdriver\"]"));
        assert!(
            cargo.contains("tauri-plugin-wdio-webdriver = { version"),
            "the plugin must be an optional dependency"
        );
        assert!(cargo.contains("optional = true"));
    }

    /// The global Tauri bridge the harness needs must live in the override config only.
    #[test]
    fn the_global_tauri_bridge_is_not_in_the_shipped_config() {
        let shipped = include_str!("../tauri.conf.json");
        assert!(
            !shipped.contains("withGlobalTauri"),
            "withGlobalTauri belongs in tauri.wdio.conf.json, not the shipped config"
        );
        let override_cfg = include_str!("../tauri.wdio.conf.json");
        assert!(override_cfg.contains("withGlobalTauri"));
    }
}
