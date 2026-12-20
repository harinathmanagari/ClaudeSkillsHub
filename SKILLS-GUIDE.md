# Claude Skills — what's installed and how to use it

Set up 2026-12-18. All plugins are from the official `claude-plugins-official`
marketplace, installed at **user scope** (active in every project).
Start a **new session** for them to load.

## Why these
Picked from ~5,850 directory plugins, preferring Anthropic-built or
partner-reviewed ones that fit your stack (TypeScript/Node, Python, Docker,
AKS/Azure, Azure DevOps, AI agents, data analysis). Combined always-on context
cost is ~3.6k tokens per session; everything else loads only when used.

## Daily workflow
| Plugin | Use it for | How to trigger |
|---|---|---|
| **superpowers** (obra, #1 in directory) | Brainstorm → plan → execute, TDD, systematic debugging, verification before "done" | Automatic; or say "brainstorm this", "write a plan", "debug this systematically" |
| **feature-dev** | Guided feature build with explorer / architect / reviewer agents | `/feature-dev <what to build>` |
| **pr-review-toolkit** | Deep PR review: silent failures, tests, types, comments | `/review-pr` |
| **commit-commands** | Commit, push and open a PR in one go; clean up merged branches | `/commit`, `/commit-push-pr`, `/clean_gone` |

## Keeping Claude tuned to each repo
| Plugin | Use it for | How to trigger |
|---|---|---|
| **claude-code-setup** | Scan a repo and recommend hooks, skills, MCP servers, subagents | "recommend Claude automations for this repo" |
| **claude-md-management** | Audit/improve CLAUDE.md; capture learnings from a session | `/revise-claude-md`, "improve my CLAUDE.md" |
| **hookify** | Turn "never do X again" into a hook rule | `/hookify <behavior to block>` |

## Building your own
| Plugin | Use it for | How to trigger |
|---|---|---|
| **skill-creator** | Create, improve and eval your own skills (put them in this folder or `~/.claude/skills/`) | "create a skill that…" |
| **agent-sdk-dev** | Scaffold and verify Claude Agent SDK apps (TS or Python) | `/new-sdk-app` |
| **mcp-server-dev** | Design and build MCP servers / MCP apps / MCPB bundles | "build an MCP server for…" |

## Code intelligence (no prompts needed)
- **typescript-lsp** → `typescript-language-server` (installed via npm -g)
- **pyright-lsp** → `pyright-langserver` (installed via npm -g)

## Already had / built in (not reinstalled)
- **azure** (Azure skills + MCP), **context7** (live library docs)
- Built-in: `docx`, `pdf`, `pptx`, `xlsx`, `frontend-design`, `dataviz`,
  `/code-review`, `/security-review`, `/simplify`, `/init`

## Deliberately skipped
- `frontend-design`, `code-review`, `code-simplifier` plugins — duplicate built-ins
- `security-guidance` — runs hooks + an LLM review on every prompt/stop (slow, costly);
  use `/security-review` on demand instead
- `github`, `playwright` — you mostly use Azure DevOps; the app already has a browser pane

## Skills Hub (browse + one-click install)
Open http://localhost:4177 (or double-click `Open Skills Hub.html`, or run
`skills-hub/start.sh` / `skills-hub\start.bat`). It lists every installable plugin, the full
Claude directory, and skills trending on GitHub; security-checks each one before showing or
installing it; checks for new ones daily; and installs with one click.
Details: [skills-hub/README.md](skills-hub/README.md).

To write your own skill, use **Build a skill** in Skills Hub: describe it, and it writes a SKILL.md
that follows Anthropic's current guidelines and passes the security check (with or without AI).

To install skills yourself (Claude app, terminal, shell, or by copying a skill folder), see
[INSTALL-SKILLS-MANUALLY.md](INSTALL-SKILLS-MANUALLY.md).

## Manage
```bash
claude plugin list
```
```bash
claude plugin disable <name>@claude-plugins-official
```
```bash
claude plugin update <name>@claude-plugins-official
```
