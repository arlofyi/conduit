---
name: machines
description: Run a command on another computer (a server, a build box, a machine on the person's tailnet) through Conduit, without holding a key or a password. Use when the work is on a remote machine: checking a service, reading logs, looking at disk or processes, deploying when asked. Use this in place of typing ssh yourself.
---

# Machines

The person has given this project one or more machines. You reach them with two tools from
the `conduit-machines` server:

- `list_machines` shows the machines you may use, who you are signed in as on each,
  whether it is reachable now, and whether the person is asked before each command.
- `run_on_machine` runs one shell command on a machine and returns what it printed and its
  exit code.

Call `list_machines` first. Use the names it gives.

## How to work

- Conduit signs in for you. Never ask for, look for or type a password or a key, and do
  not open your own ssh connection to a machine in the list.
- Nobody is at a keyboard there. A command that stops to ask a question hangs until it is
  cut off, so pass the flags that stop a prompt (`-y`, `--yes`, `--non-interactive`).
- Read before you change. Do not delete, overwrite, restart or deploy anything unless the
  person asked for exactly that.
- Each call is a fresh shell in the home folder. `cd` and variables do not carry over, so
  join steps with `&&` in one command.
- A command is cut off after a minute unless you pass `timeout_seconds`. For work longer
  than the tool allows, start it in the background on the machine (`nohup`, `tmux`) and
  look in on it with a later call.
- Every command you send is written down where the person can read it.

## When a command is not run

- "Not run": the person said no, or did not answer. Do not try another way around. Tell
  them what you wanted to run and why.
- "Did not finish": the reason follows (the machine is off, the sign-in was refused, it
  ran out of time). Report it. A changed host key is never something to work around.
- "You have no machine called ...": use a name from `list_machines`. If the machine you
  need is not there, ask the person to add this project to it in Conduit's Settings,
  under Machines.
