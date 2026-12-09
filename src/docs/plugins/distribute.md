---
title: Distribute a plugin · Conduit docs
description: Make a Conduit plugin installable from a Git repository: repository layout, what install and update do, limits, and which addresses are refused.
lede: Anyone can install a plugin from a public Git repository. Here is how to lay yours out, and exactly what install and update do on the other side.
label: Distribute
order: 8
summary: Lay out a repository so others can install your plugin from Git, and what install and update do.
---

# Distribute a plugin

People install a plugin from a repository with Settings, Plugins, **Install from Git…**. They type an address and may name a branch or tag.

## Lay out the repository

```text
my-notes/                 the repository root
  manifest.json           must be here, at the root
  main.js                 built and committed as it runs
  styles.css
  skills/notes/SKILL.md
  README.md               say what the plugin does and what it reaches
```

| Requirement | Detail |
| --- | --- |
| Public, over `https://` | No `ssh`, `git://` or `file://`. No user name, password or token in the address. A repository that needs a sign-in cannot be installed. |
| `manifest.json` at the root | With your files built and committed as they run. |
| No build on install | Conduit runs no `npm install` and no build. Commit the output. |
| No symbolic links | Anywhere in the repository. |
| A new id | The plugin's `id` must not belong to a plugin already installed. Install never replaces a plugin. |

> [!TIP]
> If you write in TypeScript or JSX, commit the compiled `main.js` on the branch people install from. A release branch or tag that holds only built files works well: people type its name in the dialog.

## What install does

1. Downloads the repository with the system's `git`, into a staging folder.
2. Checks it: the limits below, no symbolic link, a valid `manifest.json` at the root, an id not already installed.
3. Puts it in the plugins folder and removes its `.git` folder.
4. Records the address, the branch and the commit in `.conduit-source.json`.

> [!IMPORTANT]
> **Install runs nothing of yours.** The plugin arrives switched off and unapproved. The person turns it on through the usual approval dialog, after which it runs for the first time.

## What update does

A plugin installed this way has an **Update** button on its row. It downloads the same address again.

| If | Then |
| --- | --- |
| The download or a check fails | Nothing changes. The plugin stays as it was, on if it was on. |
| The new files are about to replace the old | The plugin is turned off and Developer mode is cleared. `data.json` is kept. |
| Replacing fails after that point | The old files are put back and the plugin stays off. The error ends with `The plugin was turned off; turn it on again to keep using the old version.` |
| Replacing succeeds | The person switches it on and approves the new files. Nothing of the new version runs before that. |

## Addresses that are refused

Only this computer's own addresses are refused, with `That address is this computer.`:

- `localhost` and names ending `.localhost`
- `127.x`, `0.0.0.0`, `::1` and `::`

Odd numeric spellings of an address, such as `127.1`, `2130706433` or `0x7f.1`, are refused with `Write a numeric host as four numbers, like 192.0.2.1.`

The check reads the address as typed. A redirect, or a name whose DNS points at this computer, is not caught. Addresses on the local network, such as `10.x` and `192.168.x`, are not refused.

## Limits

| What | Limit |
| --- | --- |
| Address length | 2,048 characters |
| Download time | 120 s |
| Files and folders in the repository | 5,000 |
| Repository size | 64 MiB |

## Good manners for a published plugin

- **Say what it reaches** in the `description` and the README: which folders, which hosts, which programs. The person approving it reads that line first.
- **Keep `main.js` readable.** People are asked to read it before they approve. A minified bundle asks them to trust you blind.
- **Bump `version`** on each change, so people can tell what they are approving.
- **Set `minAppVersion`** to the oldest Conduit you tested on.
- **There is no agent tool for installing a plugin.** Installing is the person's act, so do not write instructions that ask an agent to do it.
