//! A shorter prompt for the right column's shells: `conduit %` instead of
//! `me@My-MacBook-Pro conduit %`.
//!
//! The long text is the operating system's STOCK prompt, and only that is shortened. A
//! prompt the person built (powerlevel10k, starship, their own `PS1`) is left exactly as it
//! is: replacing it would be worse than a long one.
//!
//! An environment variable cannot do this. `/etc/zshrc` and `/etc/profile` assign the
//! prompt while the shell starts, after the environment is read. Only something that runs
//! after the person's own startup files can see what they ended up with:
//!
//! - **zsh** starts with `ZDOTDIR` pointing at a directory Conduit writes. Each file there
//!   sources the person's own file of the same name, and `.zshrc` then puts `ZDOTDIR` back
//!   and looks at the prompt. This is the route editors use for shell integration.
//! - **bash** gets `PROMPT_COMMAND`, which runs once before the first prompt and removes
//!   itself, unless a startup file set its own (then theirs wins and nothing is shortened).
//!
//! Every failure leaves the shell as it would have been without this module.
#![cfg_attr(windows, allow(dead_code))]

use std::io;
use std::path::{Path, PathBuf};

/// Carries the person's own `ZDOTDIR` (empty when they have none) past the redirect.
pub const USER_ZDOTDIR_VAR: &str = "CONDUIT_USER_ZDOTDIR";

/// The prompt macOS assigns in `/etc/zshrc`, and what replaces it.
const ZSH_STOCK: &str = "%n@%m %1~ %# ";
const ZSH_SHORT: &str = "%1~ %# ";

/// bash's stock prompts: macOS's `/etc/bashrc`, and the built-in one.
const BASH_STOCK: [&str; 2] = [r"\h:\W \u\$ ", r"\s-\v\$ "];
const BASH_SHORT: &str = r"\W \$ ";

/// Sources the person's own startup file `name`, from their `ZDOTDIR` or their home.
fn zsh_source(name: &str) -> String {
    format!(
        "__conduit_d=\"${{{USER_ZDOTDIR_VAR}:-$HOME}}\"\n\
         [ -r \"$__conduit_d/{name}\" ] && . \"$__conduit_d/{name}\"\n\
         unset __conduit_d\n"
    )
}

/// The four startup files, as (file name, contents).
///
/// `.zshenv` and `.zprofile` only pass through. `.zshrc` is where the work is: it first
/// points history back at the person's own file (`/etc/zshrc` has by then derived
/// `HISTFILE` from the redirected `ZDOTDIR`), restores `ZDOTDIR` so everything after this
/// shell behaves as if nothing happened, runs the person's `.zshrc`, and only then looks at
/// the prompt. `.zlogin` is normally read from the restored directory; the copy here covers
/// a `.zshrc` that could not run to its end.
pub fn zsh_files() -> Vec<(&'static str, String)> {
    let zshrc = format!(
        "__conduit_own=\"$ZDOTDIR\"\n\
         case \"$HISTFILE\" in \"$__conduit_own\"/*) \
         HISTFILE=\"${{{USER_ZDOTDIR_VAR}:-$HOME}}/${{HISTFILE##*/}}\";; esac\n\
         if [ -n \"${USER_ZDOTDIR_VAR}\" ]; then ZDOTDIR=\"${USER_ZDOTDIR_VAR}\"; \
         else unset ZDOTDIR; fi\n\
         unset __conduit_own\n\
         {source}\
         unset {USER_ZDOTDIR_VAR}\n\
         [ \"$PROMPT\" = '{ZSH_STOCK}' ] && PROMPT='{ZSH_SHORT}'\n\
         :\n",
        source = zsh_source(".zshrc"),
    );
    vec![
        (".zshenv", zsh_source(".zshenv")),
        (".zprofile", zsh_source(".zprofile")),
        (".zshrc", zshrc),
        (".zlogin", zsh_source(".zlogin")),
    ]
}

/// Where the zsh files live. Per data dir, so a dev build and the installed app never
/// rewrite each other's.
pub fn zsh_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("shell-init").join("zsh")
}

/// Write the zsh files. Rewritten at every shell spawn: they are tiny, and a file left by
/// an older build must not outlive it.
pub fn write_zsh_dir(data_dir: &Path) -> io::Result<PathBuf> {
    let dir = zsh_dir(data_dir);
    std::fs::create_dir_all(&dir)?;
    for (name, body) in zsh_files() {
        std::fs::write(dir.join(name), body)?;
    }
    Ok(dir)
}

/// The one-shot bash hook: shorten a stock `PS1`, then remove itself.
fn bash_prompt_command() -> String {
    let stock = BASH_STOCK
        .iter()
        .map(|p| format!("'{p}'"))
        .collect::<Vec<_>>()
        .join("|");
    format!("case \"$PS1\" in {stock}) PS1='{BASH_SHORT}';; esac; unset PROMPT_COMMAND")
}

fn sh_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

/// Environment assignments to put directly before `exec <shell> -i -l`, with a trailing
/// space, or "" for a shell this module does not know. `zsh_dir` is `None` when the files
/// could not be written; zsh then starts untouched.
///
/// The assignments are evaluated by the wrapper that runs the `exec`, which is how the
/// person's own `ZDOTDIR` is read at the last moment instead of from Conduit's environment.
pub fn exec_prefix(shell: &str, zsh_dir: Option<&Path>) -> String {
    let base = shell.rsplit('/').next().unwrap_or(shell);
    match base {
        "zsh" => match zsh_dir.and_then(Path::to_str) {
            Some(dir) => format!(
                "{USER_ZDOTDIR_VAR}=\"${{ZDOTDIR-}}\" ZDOTDIR={} ",
                sh_quote(dir)
            ),
            None => String::new(),
        },
        "bash" => format!("PROMPT_COMMAND={} ", sh_quote(&bash_prompt_command())),
        _ => String::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    #[test]
    fn unknown_shells_and_an_unwritable_dir_change_nothing() {
        assert_eq!(exec_prefix("/usr/bin/fish", None), "");
        assert_eq!(exec_prefix("/bin/zsh", None), "");
        assert_eq!(exec_prefix("/bin/sh", Some(Path::new("/x"))), "");
    }

    #[test]
    fn zsh_prefix_carries_the_persons_zdotdir_and_quotes_ours() {
        let p = exec_prefix("/bin/zsh", Some(Path::new("/data dir/it's/zsh")));
        assert_eq!(
            p,
            "CONDUIT_USER_ZDOTDIR=\"${ZDOTDIR-}\" ZDOTDIR='/data dir/it'\\''s/zsh' "
        );
    }

    #[test]
    fn bash_prefix_is_one_quoted_assignment_naming_both_stock_prompts() {
        let p = exec_prefix("/opt/homebrew/bin/bash", None);
        assert!(p.starts_with("PROMPT_COMMAND='"), "{p}");
        assert!(p.ends_with("' "), "{p}");
        assert!(p.contains(r"\h:\W \u\$ "));
        assert!(p.contains(r"\s-\v\$ "));
        assert!(p.contains("unset PROMPT_COMMAND"));
    }

    fn have(bin: &str) -> bool {
        Path::new(bin).is_file()
    }

    fn temp(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("conduit-prompt-{tag}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    /// Run a real interactive zsh the way a shell pane does, and print what it ended with.
    fn run_zsh(user_dir: &Path, user_zdotdir: Option<&Path>, print: &str) -> String {
        let ours = write_zsh_dir(&temp("data")).unwrap();
        let mut cmd = Command::new("/bin/sh");
        cmd.arg("-c")
            .arg(format!(
                "{}exec /bin/zsh -i -c {}",
                exec_prefix("/bin/zsh", Some(&ours)),
                sh_quote(print)
            ))
            .env("HOME", user_dir)
            .env_remove("ZDOTDIR")
            .env_remove("PROMPT")
            .env_remove("PS1");
        if let Some(z) = user_zdotdir {
            cmd.env("ZDOTDIR", z);
        }
        let out = cmd.output().unwrap();
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    }

    #[test]
    fn zsh_runs_the_persons_files_and_ends_as_if_never_redirected() {
        if !have("/bin/zsh") {
            return;
        }
        let home = temp("home");
        std::fs::write(home.join(".zshenv"), "ENV_SEEN=1\n").unwrap();
        std::fs::write(home.join(".zshrc"), "RC_SEEN=1\n").unwrap();
        let out = run_zsh(
            &home,
            None,
            "print -r -- \"$ENV_SEEN|$RC_SEEN|${ZDOTDIR-unset}|${CONDUIT_USER_ZDOTDIR-unset}|${HISTFILE-}\"",
        );
        let parts: Vec<&str> = out.split('|').collect();
        assert_eq!(&parts[..4], ["1", "1", "unset", "unset"], "{out}");
        assert!(
            !parts[4].contains("shell-init"),
            "history went to our dir: {out}"
        );
    }

    #[test]
    fn zsh_restores_a_zdotdir_the_person_had() {
        if !have("/bin/zsh") {
            return;
        }
        let home = temp("home");
        let own = temp("own");
        std::fs::write(own.join(".zshrc"), "RC_SEEN=own\n").unwrap();
        let out = run_zsh(&home, Some(&own), "print -r -- \"$RC_SEEN|$ZDOTDIR\"");
        assert_eq!(out, format!("own|{}", own.display()));
    }

    #[test]
    fn zsh_keeps_a_prompt_the_person_set() {
        if !have("/bin/zsh") {
            return;
        }
        let home = temp("home");
        std::fs::write(home.join(".zshrc"), "PROMPT='mine> '\n").unwrap();
        assert_eq!(run_zsh(&home, None, "print -r -- \"$PROMPT\""), "mine>");
    }

    /// Only macOS is known to assign this stock prompt, in `/etc/zshrc`.
    #[cfg(target_os = "macos")]
    #[test]
    fn zsh_shortens_the_stock_macos_prompt() {
        let home = temp("home");
        let stock = {
            let out = Command::new("/bin/zsh")
                .args(["-i", "-c", "print -r -- \"$PROMPT\""])
                .env("HOME", &home)
                .env_remove("ZDOTDIR")
                .env_remove("PROMPT")
                .env_remove("PS1")
                .output()
                .unwrap();
            String::from_utf8_lossy(&out.stdout)
                .trim_end_matches('\n')
                .to_string()
        };
        if stock != ZSH_STOCK {
            return; // this machine's /etc/zshrc was changed; nothing to shorten
        }
        let out = run_zsh(&home, None, "print -r -- \"[$PROMPT]\"");
        assert_eq!(out, format!("[{ZSH_SHORT}]"));
    }

    #[test]
    fn bash_shortens_a_stock_prompt_once_and_keeps_any_other() {
        if !have("/bin/bash") {
            return;
        }
        let run = |ps1: &str| {
            let script = format!(
                "PS1={}; eval \"$PROMPT_COMMAND\"; printf '%s|%s' \"$PS1\" \"${{PROMPT_COMMAND-unset}}\"",
                sh_quote(ps1)
            );
            let out = Command::new("/bin/sh")
                .arg("-c")
                .arg(format!(
                    "{}exec /bin/bash --noprofile --norc -c {}",
                    exec_prefix("/bin/bash", None),
                    sh_quote(&script)
                ))
                .output()
                .unwrap();
            String::from_utf8_lossy(&out.stdout).to_string()
        };
        assert_eq!(run(r"\h:\W \u\$ "), r"\W \$ |unset");
        assert_eq!(run(r"\s-\v\$ "), r"\W \$ |unset");
        assert_eq!(run("mine> "), "mine> |unset");
    }
}
