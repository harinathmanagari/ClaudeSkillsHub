# Install Claude skills by hand

[Skills Hub](http://localhost:4177) installs skills with one click and checks them first. This
guide covers installing them yourself, on **macOS** or **Windows** (Linux works like macOS, with
the differences noted).

> In Skills Hub, **Install manually** shows this guide with only your system's commands, and a
> switch for macOS, Windows and Linux.

There are two kinds of thing you can install:

- **Plugins** bundle one or more skills (and sometimes agents, hooks or MCP servers). They come
  from a *plugin source* (Claude calls it a marketplace) and have names like
  `commit-commands@claude-plugins-official`. `claude-plugins-official` is Anthropic's source
  and is already set up.
- **Skill folders** are a single folder with a `SKILL.md` file. You copy them into place.

## Where to type the commands

| System | Use | How to open it |
|---|---|---|
| macOS | **Terminal** | Press ⌘ Space, type Terminal, press Return |
| Windows | **PowerShell** (not Command Prompt) | Press Start, type PowerShell, press Enter |
| Linux | A terminal | From your app menu |

The `claude` commands are the same everywhere. Paths and file commands differ, so those steps
have a version for each system.

| | macOS / Linux | Windows |
|---|---|---|
| Your skills folder | `~/.claude/skills` | `$HOME\.claude\skills` (same as `%USERPROFILE%\.claude\skills`) |
| A project's skills folder | `<project>/.claude/skills` | `<project>\.claude\skills` |
| Your settings | `~/.claude/settings.json` | `$HOME\.claude\settings.json` |

## Before you install: check it

A plugin can run code on your computer, so check it first. Go to the `Claude Skills` folder
(the one that contains `skills-hub`), then run the check. It reads the files only and runs
nothing.

**macOS / Linux**

```bash
node skills-hub/check-skill.mjs commit-commands@claude-plugins-official
```
```bash
node skills-hub/check-skill.mjs anthropics/skills/skills/pdf
```
```bash
node skills-hub/check-skill.mjs ~/Downloads/my-skill
```

**Windows (PowerShell)**

```powershell
node skills-hub\check-skill.mjs commit-commands@claude-plugins-official
```
```powershell
node skills-hub\check-skill.mjs anthropics/skills/skills/pdf
```
```powershell
node skills-hub\check-skill.mjs "$HOME\Downloads\my-skill"
```

It takes a plugin name, a GitHub repository, a folder inside one, or a folder on your computer.

| Result | What to do |
|---|---|
| ✓ Passed | Fine to install |
| ⚠ Warnings | Read each warning, then decide |
| ✕ Blocked | Don't install it |

Add `--all` to see every finding, or `--json` for machine-readable output. It's an automated
check for known risky patterns and can miss things, so install skills from authors you trust.

## 1. Install a plugin from a source you already have

These work the same on every system.

**In the Claude app:** click **+** next to the prompt box, choose **Add plugins**, pick the
plugin, then choose who gets it (see [Who gets it](#who-gets-it)).

**In a Claude Code session** (run `claude` in Terminal or PowerShell): type

```text
/plugin install commit-commands@claude-plugins-official
```

or type `/plugin` to browse the **Discover** tab.

**From Terminal or PowerShell**, without opening Claude:

```bash
claude plugin install commit-commands@claude-plugins-official
```

Then start a new session (or run `/reload-plugins` in an open one). Type `/` and look for the
plugin's skills, named `/<plugin>:<skill>`, for example `/commit-commands:commit`.

To see what's available, browse Skills Hub, or list every plugin your sources offer:

```bash
claude plugin list --available --json
```

### Who gets it

| Scope | Add to the command | Who gets it | Recorded in (macOS / Linux) | Recorded in (Windows) |
|---|---|---|---|---|
| User (default) | nothing | You, in every project | `~/.claude/settings.json` | `$HOME\.claude\settings.json` |
| Project | `--scope project` | Everyone working in this repository | `.claude/settings.json` (commit it) | `.claude\settings.json` (commit it) |
| Local | `--scope local` | You, in this repository only | `.claude/settings.local.json` | `.claude\settings.local.json` |

Run project and local commands from inside the project folder, for example `cd ~/src/my-app` on
macOS or `cd $HOME\src\my-app` on Windows. With project scope, each collaborator also runs the
install command once in their own clone.

## 2. Install a plugin from a GitHub repository

The same on every system. Add the repository as a plugin source, find the name it registered
under, then install:

```bash
claude plugin marketplace add owner/repo
```
```bash
claude plugin marketplace list
```
```bash
claude plugin install plugin-name@source-name
```

- Pin a tag or branch: `claude plugin marketplace add owner/repo#v1.2.0`
- Other git hosts: use the full `https://…git` clone URL. A folder on your computer: `./path`
  on macOS, `.\path` on Windows.
- Claude Code 2.1.292 and later can do it in one step:
  `claude plugin install plugin-name --marketplace owner/repo`. Check your version with
  `claude --version` (this Mac has 2.1.286).
- Plugins from sources other than Anthropic's don't update on their own. Update one with
  `claude plugin update plugin-name@source-name`.

If the repository has no `.claude-plugin/marketplace.json`, adding it fails. Install its skills
as folders instead (next section).

## 3. Install a single skill folder

A skill is a folder containing `SKILL.md`. Put it in your skills folder (all your projects) or a
project's skills folder (that project; commit it to share it with your team). Copying one out
of a GitHub repository needs Git:

- **macOS:** if Git isn't installed, macOS offers to install it the first time you run `git`.
- **Windows:** install Git for Windows from <https://git-scm.com/download/win>. Or skip Git: on
  the repository's GitHub page choose **Code → Download ZIP**, unzip it, and copy the folder that
  holds `SKILL.md` into `$HOME\.claude\skills`.
- **Linux:** install it with your package manager, for example `sudo apt install git`.

**macOS / Linux**

```bash
git clone --depth 1 https://github.com/owner/repo.git /tmp/repo
```
```bash
find /tmp/repo -name SKILL.md
```
```bash
mkdir -p ~/.claude/skills && cp -R "/tmp/repo/path/to/skill-folder" ~/.claude/skills/
```

**Windows (PowerShell)**

```powershell
git clone --depth 1 https://github.com/owner/repo.git "$env:TEMP\repo"
```
```powershell
Get-ChildItem "$env:TEMP\repo" -Recurse -Filter SKILL.md | ForEach-Object FullName
```
```powershell
New-Item -ItemType Directory -Force "$HOME\.claude\skills" | Out-Null; Copy-Item -Recurse "$env:TEMP\repo\path\to\skill-folder" "$HOME\.claude\skills\"
```

**A folder downloaded from Skills Hub's builder** (a `.zip` holding `<name>/SKILL.md`):

- macOS / Linux: `mkdir -p ~/.claude/skills && unzip ~/Downloads/<name>.zip -d ~/.claude/skills`
- Windows: `Expand-Archive "$HOME\Downloads\<name>.zip" "$HOME\.claude\skills"`

Claude picks up new skill folders in sessions that are already open. If one doesn't appear,
run `/reload-skills`. Use it by typing `/<name>`, or let Claude use it when your request matches
its description.

## 4. Make your own skill

- Use **Build a skill** in Skills Hub: describe it and get a checked SKILL.md (with or without AI).
- Ask Claude: "create a skill that …" (the `skill-creator` plugin is installed).
- Or scaffold a plugin: `claude plugin init my-skill` creates it in your skills folder.
- Or create `my-skill/SKILL.md` in your skills folder yourself:

```markdown
---
description: What it does, and when Claude should use it.
---

Step-by-step instructions for Claude.
```

## Check what's installed

- **Skills Hub → Installed** lists every plugin with the skills it adds, plus your personal
  skill folders, and checks their files on disk. Plugins you install by hand show up there too.
- Plugins, on any system: `claude plugin list`
- Skill folders: `ls ~/.claude/skills` on macOS / Linux, `Get-ChildItem "$HOME\.claude\skills"`
  on Windows.
- In a session: type `/` to see every skill, or `/plugin` and open the **Installed** tab.
- What a plugin adds and costs: `claude plugin details <name>`

## Turn off, update or remove

**Plugins** (the same on every system):

| To | Command |
|---|---|
| Turn off for now | `claude plugin disable <name>@<source>` |
| Turn back on | `claude plugin enable <name>@<source>` |
| Update | `claude plugin update <name>@<source>` |
| Remove | `claude plugin uninstall <name>@<source>` (add `--scope project` if installed there) |
| Remove a whole source | `claude plugin marketplace remove <source>` (this can uninstall its plugins) |

**Skill folders** (or use **Remove** in Skills Hub, which keeps a copy you can restore):

| To | macOS | Windows (PowerShell) | Linux |
|---|---|---|---|
| Turn off (move it out) | `mv ~/.claude/skills/<name> ~/.Trash/` | `Move-Item "$HOME\.claude\skills\<name>" "$env:TEMP\"` | `mv ~/.claude/skills/<name> /tmp/` |
| Turn back on | `mv ~/.Trash/<name> ~/.claude/skills/` | `Move-Item "$env:TEMP\<name>" "$HOME\.claude\skills\"` | `mv /tmp/<name> ~/.claude/skills/` |
| Update | Copy the new version over it | Copy the new version over it | Copy the new version over it |

On Linux, `/tmp` is emptied when the computer restarts.

Changes load in new sessions, or after `/reload-plugins` in an open one.

## Run Skills Hub

From the `skills-hub` folder:

| System | Start it | Stop it | Start at every login |
|---|---|---|---|
| macOS | `./start.sh` | `./start.sh --stop` | `./install-autostart.sh` (undo: `./uninstall-autostart.sh`) |
| Windows | `.\start.bat` in PowerShell, or double-click `start.bat` | Close its minimized window | — |
| Linux | `./start.sh` | `./start.sh --stop` | — |

## If something goes wrong

- **"not found in any marketplace"**: add its source first (section 2).
- **A skill doesn't appear**: run `/reload-skills` or `/reload-plugins`, or start a new session.
- **Windows: "claude.ps1 cannot be loaded because running scripts is disabled"**: Claude Code
  was installed through npm, and PowerShell blocks npm's launcher scripts. Type `claude.cmd`
  instead of `claude` (and `npm.cmd` instead of `npm`), or reinstall Claude Code with its native
  Windows installer.
- **Windows: `git` or `node` "is not recognized"**: install Git for Windows or Node.js, then open
  a new PowerShell window.
- **"This plugin runs a setup command"**: some plugins install by running a command. Read that
  command before you accept it.
- More help: <https://code.claude.com/docs/en/discover-plugins> and
  <https://code.claude.com/docs/en/skills>
