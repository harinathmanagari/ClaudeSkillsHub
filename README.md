# Skills Hub

A local web page for browsing, security-checking and installing Claude Code skills (plugins).

Open **http://localhost:4177**, or double-click `../Open Skills Hub.html`.

## Start it

| | |
|---|---|
| macOS / Linux | `./start.sh` — starts it in the background and opens the page. `./start.sh --foreground` runs it in the terminal; `./start.sh --stop` stops it. |
| Windows | `start.bat` — starts it in a minimized window and opens the page. `start.bat --foreground` runs it in the console. |
| macOS, at every login | `./install-autostart.sh` (undo with `./uninstall-autostart.sh`). This is how it runs on this Mac now. |

Needs Node.js 18+ and the `claude` command. The AI packages are optional; everything else has no dependencies.

## What it shows

| View | What's in it |
|---|---|
| **New** | Skills that appeared since tracking started and passed the security check (kept 30 days) |
| **Trending on GitHub** | Top skill repos by stars gained per day, each repo security-checked |
| **Install from Claude** | Everything in your plugin sources that passed the check, with install counts |
| **Installed** | Every installed plugin with the skills, commands and agents it adds, plus your personal skill folders in `~/.claude/skills`. All checked from the files on disk, including ones you installed by hand. **Uninstall** removes a plugin; **Remove** moves a skill folder into `data/removed-skills` so you can **Restore** it. |
| **Full directory** | The Claude app's plugin directory (~5,900); checked entries only |
| **Blocked** | Skills that failed the check, with the evidence. Installed ones are listed first, with Uninstall/Remove |
| **Build a skill** | Describe a skill in plain words; get a SKILL.md that follows Anthropic's current guidelines and passes the security check. Copy it, download it (SKILL.md or the folder as .zip) or save it to `~/.claude/skills` |
| **Install manually** | Step-by-step guide for the Claude app, a terminal session or your shell, with copy buttons. Commands follow the selected system (macOS, Windows or Linux), detected automatically |

Every skill also has an **Install manually** (or **Manage manually**) link with its exact commands.

## Security check

Before a skill is shown or installed, Skills Hub downloads its exact source (the pinned commit
the CLI would install) into a throwaway folder and reads every file. **Nothing in it is run.**
Each download gets its own new folder, extracted by the system `tar`, never follows symlinks,
and is deleted right after the check.

It looks for:

- **Code that runs on its own** (hooks, MCP servers and the scripts they launch): downloading
  and running code, contacting the internet, starting at login, wiping files.
- **Malicious patterns anywhere**: reverse shells, crypto miners, decoding and `eval`-ing hidden
  code, scripts that read credentials and upload data, uploads to request catchers.
- **Prompt injection** in skill instructions: "ignore previous instructions", hiding risky actions
  from you, invisible Unicode tag text, text-direction tricks, instructions hidden in HTML comments.
- **Things worth knowing**: `sudo`, reading SSH keys or the keychain, disabling permission
  prompts, bundled compiled programs, unpinned MCP packages, unrestricted `Bash` in `allowed-tools`.

Results:

| Result | Meaning | Install |
|---|---|---|
| ✓ Checked | No risky patterns (maybe a few notes) | One click |
| ⚠ Warnings | Something to read first | You confirm the exact warnings; the server refuses otherwise |
| ✕ Blocked | A serious issue | Never installed from Skills Hub |
| Not checked yet | Hidden by default ("Show skills not checked yet" reveals them) | Checked first, then as above |

After an install, the files that actually landed on disk are checked again; if they fail, the
plugin is removed straight away.

Severity depends on how code runs: the same `curl … | sh` is **blocked** in a hook (runs without
asking), a **warning** in a script (hidden behind `bash setup.sh`), and a **note** in skill
instructions (Claude shows you the exact command and asks first). Comments, printed help text,
test fixtures and text that quotes or explains an attack are treated as lower risk.

It's an automated pattern check: it can miss things, and it can't vouch for an author. Install
skills from people you trust. Rules live in `lib/scanner.mjs`; tests in `test/` (`node --test test/scanner.test.mjs`).

Limits: sources over 150 MB and non-GitHub sources can't be checked (they stay hidden).
Directory entries outside your sources are checked up to 150 a day, Anthropic- and
partner-reviewed first.

## Skill builder

Fill in what the skill should do (and optionally when to use it, steps, output format, what it
may do, who starts it). Then pick one of:

| Button | Needs | What happens |
|---|---|---|
| **Write it with AI** | AI settings (below) | Claude writes the skill, following the rules below, in under a minute |
| **Write it from a template** | Nothing | A rule-following skill built from your answers, instantly, with no AI |
| **Copy a prompt for Claude** | Nothing | Copies a prompt with all the rules; paste it into any Claude chat, then paste the answer into **Check a skill you already have** |

Whatever the source (AI, template, pasted, or a SKILL.md from anywhere), it's checked against
about 30 rules before you can save it:

- **Anthropic's format rules**: name (≤ 64 chars, lowercase/numbers/hyphens, no "anthropic" or
  "claude"), description (≤ 1,024 chars, third person, says what *and* when), only documented
  frontmatter fields (stricter for claude.ai/API "portable" skills), body under 500 lines and
  ~5,000 tokens, forward-slash paths, linked files present and one level deep, contents lists on
  long references, no time-sensitive wording.
- **Security**: no blanket `Bash`/`Bash(*)` or interpreter pre-approvals; commands that delete,
  install, push or deploy are never pre-approved; skills that deploy/send/delete run only when you
  type their name; `!`command`` lines must be read-only; no hooks without review; plus the full
  security scanner. New skills are held to a stricter bar than published ones: download-and-run,
  hidden code, credential theft, data uploads, prompt injection and hidden instructions fail
  outright (quoting them as examples to ignore is fine).

Save is disabled until every check passes; you can edit the skill in place and check again.

### Staying current with Anthropic's guidelines

Once a week (and on **Check the docs for updates now**) Skills Hub downloads Anthropic's official
skill pages: the authoring best practices, Claude Code's skills reference, the Agent Skills
specification, and the overview's security section. It:

- reads the exact limits and field lists from them (bounds-checked; built-in values if a page
  can't be read), so the checks follow the docs when they change;
- records which sections were added or removed, shown under **Show best practices**;
- with AI on, has Claude summarise the docs into the rules used for generation (only when the
  docs changed); without AI, uses the rules read from the docs plus Anthropic's checklist.

### AI settings

**Write it with AI** uses Anthropic's official SDKs (`@anthropic-ai/sdk`, `@anthropic-ai/foundry-sdk`,
installed automatically by the start scripts, optional) with Claude Opus 5.5 by default:

- **Microsoft Foundry**: your Foundry resource name, signed in with your Azure CLI login
  (`az login`) or a Foundry API key. On this Mac it's set to `wsa-sc-tools-ai-foundry` with your
  Azure login. If Claude declines a request, the SDK retries it on the fallback deployment
  (`claude-opus-4-8`).
- **Claude API**: `ant auth login`, `ANTHROPIC_API_KEY`, or a key saved in settings.

Settings live in `~/.config/skills-hub/ai.json` (only you can read it; outside this folder). Keys
are never sent back to the page. Each AI-written skill costs one request (a few thousand output
tokens); the weekly docs summary runs only when the docs changed.

## Check a skill yourself

`check-skill.mjs` runs the same security check from the command line, for skills you install by
hand. It reads files only and runs nothing.

```bash
node check-skill.mjs commit-commands@claude-plugins-official
```
```bash
node check-skill.mjs owner/repo/path/to/skill
```
```bash
node check-skill.mjs ~/Downloads/my-skill
```

On Windows, in PowerShell: `node check-skill.mjs "$HOME\Downloads\my-skill"`.

Also takes GitHub URLs and `--ref`, `--all`, `--json`. (To check a SKILL.md against the authoring
rules too, paste it into **Build a skill → Check a skill you already have**.) Exit codes: 0 passed, 1 warnings,
2 blocked, 3 couldn't check. The full manual install guide is
[../INSTALL-SKILLS-MANUALLY.md](../INSTALL-SKILLS-MANUALLY.md).

## Daily check

Once every 24 hours (and when you press **Check now**) Skills Hub updates your plugin sources,
re-reads the Claude directory, refreshes GitHub trending, security-checks anything new or
changed, and sends a notification for new skills that passed.

## Files

- `data/state.json` — tracking and security results (delete it to start over)
- `data/server.log` — log
- `data/scan-tmp/` — throwaway downloads, emptied after each check
- `data/removed-skills/` — skill folders you removed in the page, kept so you can restore them
- `~/.config/skills-hub/ai.json` — AI settings (outside this folder)

Tests: `npm test` (scanner and builder).

## Safety of the server itself

- Listens on `127.0.0.1` only and answers only to `localhost` / `127.0.0.1` host names.
- Actions need a per-run token that only this page receives, and are refused from other sites.
- It installs only plugins the `claude` CLI lists, adds only GitHub repos shown in the page,
  and never runs anything through a shell. Plugins that need a setup command are never
  auto-confirmed.

Optional: set `GITHUB_TOKEN` (in the launchd plist's `EnvironmentVariables`) for higher GitHub
API limits.
