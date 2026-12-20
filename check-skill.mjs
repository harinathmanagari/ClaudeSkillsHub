#!/usr/bin/env node
/**
 * check-skill — security-check a skill or plugin before you install it by hand.
 * Uses the same rules as Skills Hub (lib/scanner.mjs). Reads files only; nothing in the skill is run.
 *
 * Usage:
 *   node check-skill.mjs <what> [--ref <branch|tag|commit>] [--all] [--json]
 *
 * <what> can be:
 *   ./path/to/folder                 a skill or plugin folder on your computer
 *   owner/repo                       a whole GitHub repository
 *   owner/repo/path/to/skill         one folder inside a GitHub repository
 *   https://github.com/owner/repo/tree/<ref>/<path>
 *   name@marketplace                 a plugin from one of your plugin sources
 *
 * Exit codes: 0 passed, 1 has warnings, 2 blocked, 3 couldn't check.
 */
import { existsSync, statSync } from 'node:fs';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { scanTree } from './lib/scanner.mjs';
import { Fetcher, inside } from './lib/fetcher.mjs';

const HOME = os.homedir();
const ID_RE = /^[A-Za-z0-9_.-]+@[A-Za-z0-9_.-]+$/;
const REPO_RE = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)(?:\/(.+))?$/;

// ---------------------------------------------------------------- args
const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const option = (name) => {
  const i = argv.indexOf(name);
  return i > -1 ? argv[i + 1] : null;
};
const positional = argv.filter((a, i) => !a.startsWith('--') && argv[i - 1] !== '--ref');
const JSON_OUT = flag('--json');
const ALL = flag('--all');

if (!positional.length || flag('--help') || flag('-h')) {
  console.log(`Security-check a skill or plugin before installing it by hand.

  node check-skill.mjs <what> [--ref <branch|tag|commit>] [--all] [--json]

  <what>   ./folder | owner/repo | owner/repo/path | GitHub URL | name@marketplace

Exit codes: 0 passed, 1 has warnings, 2 blocked, 3 couldn't check.`);
  process.exit(positional.length ? 0 : 3);
}

// ---------------------------------------------------------------- output
const color = process.stdout.isTTY && !process.env.NO_COLOR && !JSON_OUT;
const paint = (code) => (s) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
const bold = paint('1');
const dim = paint('2');
const red = paint('31');
const amber = paint('33');
const teal = paint('36');
const SEV = { high: ['Serious', red], medium: ['Warning', amber], low: ['Note', dim], info: ['What it does', dim] };

function fail(message) {
  if (JSON_OUT) console.log(JSON.stringify({ verdict: 'error', error: message }));
  else console.error(`${red("Couldn't check it:")} ${message}`);
  process.exit(3);
}

// ---------------------------------------------------------------- resolving <what>
function resolveClaude() {
  if (process.env.CLAUDE_BIN) return process.env.CLAUDE_BIN;
  const candidates =
    process.platform === 'win32'
      ? [path.join(HOME, '.local', 'bin', 'claude.exe')]
      : [path.join(HOME, '.local/bin/claude'), '/opt/homebrew/bin/claude', '/usr/local/bin/claude'];
  return candidates.find((p) => existsSync(p)) || 'claude';
}

function claudeJson(args) {
  return new Promise((resolve, reject) => {
    execFile(resolveClaude(), args, { timeout: 60_000, maxBuffer: 32 * 1024 * 1024 }, (err, stdout) => {
      if (err) return reject(new Error(`"claude ${args.join(' ')}" failed. Is Claude Code installed?`));
      const s = String(stdout);
      try {
        resolve(JSON.parse(s.slice(s.search(/[[{]/))));
      } catch {
        reject(new Error(`unexpected output from "claude ${args.join(' ')}"`));
      }
    });
  });
}

function ghRepo(url) {
  const m = /github\.com[/:]([^/]+)\/([^/#?]+)/i.exec(url || '');
  return m ? `${m[1]}/${m[2].replace(/\.git$/, '')}` : null;
}

/** name@marketplace -> where its files come from, as the CLI would install it. */
async function resolvePlugin(id) {
  const at = id.lastIndexOf('@');
  const name = id.slice(0, at);
  const mktName = id.slice(at + 1);
  const mkts = await claudeJson(['plugin', 'marketplace', 'list', '--json']);
  const mkt = mkts.find((m) => m.name === mktName);
  if (!mkt) throw new Error(`"${mktName}" isn't one of your plugin sources. Add it first with: claude plugin marketplace add <owner/repo>`);
  let catalog;
  try {
    catalog = JSON.parse(await readFile(path.join(mkt.installLocation, '.claude-plugin', 'marketplace.json'), 'utf8'));
  } catch {
    throw new Error(`couldn't read the catalog of ${mktName}`);
  }
  const p = (catalog.plugins || []).find((x) => x.name === name);
  if (!p) throw new Error(`${mktName} has no plugin named "${name}"`);
  const src = p.source;
  if (typeof src === 'string') return { kind: 'local', dir: inside(mkt.installLocation, src), label: `${id} (from ${mktName})` };
  if (src?.source === 'command') throw new Error('this plugin installs by running a setup command, so its files can\'t be checked in advance');
  if (src?.source === 'npm' && src.package) return { kind: 'npm', pkg: src.package, version: src.version || 'latest', label: `${id} (npm ${src.package})` };
  const repo = src?.repo || ghRepo(src?.url);
  if (!repo) throw new Error("this plugin isn't hosted on GitHub, so it can't be downloaded to check");
  const ref = src.sha || src.ref || 'HEAD';
  return { kind: 'github', repo, ref, sub: String(src.path || ''), label: `${id} (GitHub ${repo}${src.path ? '/' + src.path : ''} @ ${ref.slice(0, 12)})` };
}

async function resolveTarget(what) {
  const ref = option('--ref');
  if (ID_RE.test(what) && !what.includes('/')) return resolvePlugin(what);

  const expanded = what.startsWith('~') ? path.join(HOME, what.slice(1)) : what;
  if (existsSync(expanded)) {
    if (!statSync(expanded).isDirectory()) throw new Error('give the folder that holds the skill, not a single file');
    return { kind: 'local', dir: path.resolve(expanded), label: path.resolve(expanded) };
  }

  const url = /^https?:\/\/github\.com\/([^/]+)\/([^/#?]+)(?:\/tree\/([^/]+)(?:\/(.+?))?)?\/?(?:[#?].*)?$/i.exec(what);
  if (url) {
    const repo = `${url[1]}/${url[2].replace(/\.git$/, '')}`;
    return { kind: 'github', repo, ref: ref || url[3] || 'HEAD', sub: url[4] || '', label: `GitHub ${repo}${url[4] ? '/' + url[4] : ''}` };
  }
  const short = REPO_RE.exec(what);
  if (short && !what.startsWith('.') && !what.startsWith('/')) {
    const repo = `${short[1]}/${short[2]}`;
    return { kind: 'github', repo, ref: ref || 'HEAD', sub: short[3] || '', label: `GitHub ${repo}${short[3] ? '/' + short[3] : ''}` };
  }
  throw new Error(`"${what}" isn't a folder, a GitHub repository, or a name@marketplace plugin`);
}

// ---------------------------------------------------------------- run
const what = positional[0];
let target;
try {
  target = await resolveTarget(what);
} catch (e) {
  fail(e.message);
}

if (!JSON_OUT) console.log(`Checking ${bold(target.label)}…`);

let result;
const tmp = target.kind === 'local' ? null : await mkdtemp(path.join(os.tmpdir(), 'check-skill-'));
try {
  if (target.kind === 'local') {
    result = await scanTree(target.dir);
  } else {
    const fetcher = new Fetcher(path.join(tmp, 'downloads'));
    await fetcher.reset();
    result =
      target.kind === 'npm'
        ? await fetcher.withNpm(target.pkg, target.version, (root) => scanTree(root))
        : await fetcher.withRepo(target.repo, target.ref, (root) => {
            const dir = inside(root, target.sub);
            if (!existsSync(dir)) throw new Error(`the repository has no folder "${target.sub}"`);
            return scanTree(dir);
          });
  }
} catch (e) {
  if (tmp) await rm(tmp, { recursive: true, force: true });
  fail(e.message);
}
if (tmp) await rm(tmp, { recursive: true, force: true });

const code = { passed: 0, review: 1, blocked: 2 }[result.verdict] ?? 3;

if (JSON_OUT) {
  console.log(JSON.stringify({ target: what, ...result }, null, 2));
  process.exit(code);
}

// ---------------------------------------------------------------- report
const c = result.counts;
const st = result.stats || {};
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
console.log('');
if (result.verdict === 'passed') console.log(teal(bold('✓ Passed')) + ' — no risky patterns found' + (c.low ? ` (${plural(c.low, 'note')})` : '') + '.');
else if (result.verdict === 'review') console.log(amber(bold(`⚠ ${plural(c.medium, 'warning')}`)) + ' — read them before you install.');
else console.log(red(bold(`✕ Blocked: ${plural(c.high, 'serious issue')}`)) + " — don't install this.");

const facts = [`${plural(st.files || 0, 'file')} read`];
if (st.skills) facts.push(plural(st.skills, 'skill'));
if (st.hooks?.length) facts.push(`runs automatically on ${st.hooks.join(', ')}`);
if (st.mcpServers?.length) facts.push(`MCP servers: ${st.mcpServers.join(', ')}`);
console.log(dim(facts.join(' · ')));

const shown = result.findings.filter((f) => ALL || f.severity === 'high' || f.severity === 'medium' || (f.severity === 'low' && c.low <= 8));
for (const sev of ['high', 'medium', 'low', 'info']) {
  const group = shown.filter((f) => f.severity === sev);
  if (!group.length) continue;
  const [label, tint] = SEV[sev];
  console.log(`\n${tint(bold(label))}`);
  for (const f of group) {
    console.log(`  • ${bold(f.title)}`);
    if (f.file) console.log(`    ${dim(`${f.file}${f.line ? ':' + f.line : ''}${f.count > 1 ? ` (+${f.count - 1} more in this file)` : ''}`)}`);
    if (f.excerpt) console.log(`    ${f.excerpt}`);
    if (sev !== 'info' && f.why) console.log(`    ${dim(f.why)}`);
    if (f.note) console.log(`    ${dim(f.note)}`);
  }
}
const hidden = result.findings.length - shown.length + (result.moreFindings || 0);
if (hidden > 0) console.log(dim(`\n${plural(hidden, 'more finding')} not shown. Add --all to see everything.`));

if (result.verdict !== 'blocked') {
  let next = null;
  if (ID_RE.test(what) && !what.includes('/')) next = `claude plugin install ${what}`;
  else if (target.kind === 'local' && existsSync(path.join(target.dir, 'SKILL.md'))) {
    next =
      process.platform === 'win32'
        ? `Copy-Item -Recurse "${target.dir}" "$HOME\\.claude\\skills\\${path.basename(target.dir)}"`
        : `cp -R "${target.dir}" ~/.claude/skills/${path.basename(target.dir)}`;
  }
  if (next) console.log(`\nInstall it with:\n  ${next}`);
}
console.log(dim('\nThis is an automated check for known risky patterns. It can miss things, so install skills from authors you trust.'));
process.exit(code);
