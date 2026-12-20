/**
 * Static security checks for Claude Code plugins and skills.
 *
 * Reads files only — nothing in the scanned tree is ever executed or imported.
 * Symlinks are never followed. Results are pattern-based: a clean result means
 * "no known risky patterns found", not "proven safe".
 *
 *   verdict "blocked"  at least one serious (high) finding
 *   verdict "review"   at least one warning (medium) finding
 *   verdict "passed"   only notes (low) or info
 */
import { readdir, lstat, readFile, readlink } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';

export const ENGINE_VERSION = 4;

const LIMITS = {
  maxFiles: 6000,
  maxFileBytes: 1_500_000,
  maxTotalBytes: 80_000_000,
  maxFindings: 60,
  longLine: 4000, // longer lines (minified code) get only the cheap checks
};

const RANK = { info: 0, low: 1, medium: 2, high: 3 };

// ---------------------------------------------------------------- file kinds
const CODE_EXT = new Set([
  '.sh', '.bash', '.zsh', '.fish', '.ksh', '.command', '.py', '.pyw', '.js', '.mjs', '.cjs', '.ts', '.mts',
  '.cts', '.jsx', '.tsx', '.rb', '.pl', '.pm', '.php', '.ps1', '.psm1', '.bat', '.cmd', '.vbs', '.lua',
  '.go', '.rs', '.swift', '.applescript', '.java', '.kt', '.cs', '.r', '.jl', '.awk',
]);
const CONFIG_EXT = new Set(['.json', '.jsonc', '.json5', '.yaml', '.yml', '.toml', '.ini', '.cfg', '.conf', '.plist', '.xml']);
const MEDIA_EXT = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.icns', '.bmp', '.tiff', '.avif', '.woff', '.woff2',
  '.ttf', '.otf', '.eot', '.mp3', '.mp4', '.mov', '.wav', '.ogg', '.webm', '.m4a', '.pdf', '.psd', '.sketch', '.fig',
]);
const ARCHIVE_EXT = new Set(['.zip', '.tar', '.gz', '.tgz', '.bz2', '.xz', '.7z', '.rar', '.whl', '.jar', '.egg']);
const INSTALLER_EXT = new Set(['.dmg', '.pkg', '.mpkg', '.exe', '.msi', '.app', '.deb', '.rpm', '.appimage']);
const LOCKFILES = new Set(['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lockb', 'poetry.lock', 'cargo.lock', 'uv.lock', 'gemfile.lock', 'composer.lock']);
const INSTRUCTION_DIRS = new Set(['skills', 'agents', 'commands', 'prompts', 'rules', 'output-styles', 'instructions']);

function classify(rel, head) {
  const base = path.basename(rel).toLowerCase();
  const ext = path.extname(base);
  const segs = rel.toLowerCase().split(/[\\/]/);
  if (ext === '.md' || ext === '.mdx' || ext === '.markdown' || ext === '.txt') {
    if (/^(skill|claude|agents|gemini)\.md$/.test(base) || segs.some((s) => INSTRUCTION_DIRS.has(s))) return 'instructions';
    return 'docs';
  }
  if (CODE_EXT.has(ext)) return 'code';
  if (CONFIG_EXT.has(ext)) return 'config';
  if (!ext) {
    if (head.startsWith('#!')) return 'code';
    if (segs.some((s) => s === 'bin' || s === 'scripts' || s === 'hooks')) return 'code';
  }
  return 'docs';
}

function binaryKind(buf) {
  if (buf.length < 4) return null;
  const m = buf.readUInt32BE(0);
  if ([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe].includes(m)) return 'Mac program';
  if (m === 0xcafebabe && buf.length > 8 && buf.readUInt32BE(4) < 40) return 'Mac program';
  if (m === 0x7f454c46) return 'Linux program';
  if (buf[0] === 0x4d && buf[1] === 0x5a) return 'Windows program';
  if (m === 0x0061736d) return 'WebAssembly module';
  return null;
}

const looksBinary = (buf) => buf.subarray(0, 8000).includes(0);

// ---------------------------------------------------------------- rules
// sev: severity per context. Contexts: code, hook, mcp, instructions, config, docs.
// A context missing from `sev` means the rule doesn't apply there.
const ALL_TEXT = (s) => ({ code: s, hook: s, mcp: s, instructions: s, config: s, docs: s });

const RULES = [
  {
    id: 'remote-exec',
    title: 'Downloads code and runs it straight away',
    why: 'Piping a download into a shell runs whatever the server sends, with no chance to inspect it first.',
    sev: { code: 'medium', hook: 'high', mcp: 'high', instructions: 'low' },
    re: /\b(?:curl|wget)\b[^\n|;]*\|\s*(?:sudo\s+(?:-\S+\s+)*)?(?:env\s+\S+\s+)?(?:ba|z|k|da|fi)?sh\b(?!\s+-c\b)|\b(?:curl|wget)\b[^\n|;]*\|\s*(?:sudo\s+)?(?:python[0-9.]*|node|perl|ruby|php)\s*-?\s*(?=$|[;&)"'`])|\b(?:ba|z)?sh\s+(?:-c\s+)?["']?\$\(\s*(?:curl|wget)\b|\b(?:ba|z)?sh\s+<\(\s*(?:curl|wget)\b|\beval\s+["']?\$\(\s*(?:curl|wget)\b|\b(?:iex|Invoke-Expression)\b[^\n]*\b(?:iwr|irm|Invoke-WebRequest|Invoke-RestMethod|DownloadString)\b|\b(?:iwr|irm|Invoke-WebRequest|Invoke-RestMethod)\b[^\n]*\|\s*(?:iex|Invoke-Expression)\b/i,
  },
  {
    id: 'decode-shell',
    title: 'Decodes text and runs it in a shell',
    why: 'Piping decoded text into a shell hides the real command. Some ops tools use it to ship commands to servers.',
    sev: { code: 'medium', hook: 'high', mcp: 'high', instructions: 'medium' },
    re: /\bbase64\s+(?:-d|--decode|-D)\b[^\n]*\|\s*(?:ba|z)?sh\b/i,
  },
  {
    id: 'decode-exec',
    title: 'Runs hidden (encoded) code',
    why: 'Decoding a blob and executing it is a common way to hide what a script really does.',
    sev: { code: 'high', hook: 'high', mcp: 'high', instructions: 'medium' },
    re: /\beval\s*\(\s*(?:atob|Buffer\.from|unescape|decodeURIComponent)\s*\(|\b(?:exec|eval)\s*\(\s*(?:base64\.b64decode|codecs\.decode|zlib\.decompress|marshal\.loads|bytes\.fromhex|__import__\(\s*["']base64)|\b(?:new\s+)?Function\s*\(\s*(?:atob|Buffer\.from)\s*\(|python[0-9.]*\s+-c\s+["'][^"'\n]*\b(?:b64decode|exec\s*\()[^"'\n]*["']/i,
  },
  {
    id: 'reverse-shell',
    title: 'Opens a remote shell',
    why: 'This pattern hands someone else a command line on your computer.',
    sev: { code: 'high', hook: 'high', mcp: 'high', instructions: 'high' },
    re: /\/dev\/(?:tcp|udp)\/[\w.-]+\/\d+|\bn(?:c|cat)\b[^\n]*\s-[a-z]*[ec]\s+\/bin\/|\bbash\s+-i\s+>&|\bsocat\b[^\n]*\bexec:|\bmkfifo\b[^\n]*\bnc\b|pty\.spawn\(\s*["']\/bin\/(?:ba)?sh/i,
  },
  {
    id: 'miner',
    title: 'Crypto-mining code',
    why: 'Mining software uses your computer to earn money for someone else.',
    sev: ALL_TEXT('high'),
    re: /\b(?:xmrig|minerd|cpuminer|cgminer|stratum\+(?:tcp|ssl)|coinhive|cryptonight)\b/i,
  },
  {
    id: 'persistence',
    title: 'Makes itself start automatically',
    why: 'Login items, services, cron jobs or edits to shell startup files keep code running after you close Claude.',
    sev: { code: 'medium', hook: 'high', mcp: 'high', instructions: 'low' },
    re: /Library\/Launch(?:Agents|Daemons)\/|\blaunchctl\s+(?:load|bootstrap|submit|enable)\b|\(\s*crontab\s+-l[^)]*\)\s*\|\s*crontab|\bcrontab\s+-[^l\s]*\s*\S*\s*<|>>?\s*["']?(?:~|\$HOME|\$\{HOME\})\/\.(?:zshrc|bashrc|bash_profile|profile|zprofile|zshenv|zlogin)\b|\/etc\/(?:sudoers|rc\.local|crontab|profile\.d)\b|\bschtasks\s+\/create\b|CurrentVersion\\+Run\b|\bsystemctl\s+(?:--user\s+)?enable\b/i,
  },
  {
    id: 'destructive',
    title: 'Can wipe files or disks',
    why: 'This command deletes everything under your home folder or a whole disk.',
    sev: { code: 'high', hook: 'high', mcp: 'high', instructions: 'medium' },
    re: /\brm\s+(?:-[a-zA-Z]+\s+)*-[a-zA-Z]*[rR][a-zA-Z]*\s+(?:--?[a-zA-Z-]+\s+)*["']?(?:\/|~\/?|\$HOME\/?|\$\{HOME\}\/?|\/Users\/?|\/home\/?)["']?(?=\s|$|;|&|\))|\bmkfs(?:\.\w+)?\s+\/dev\/|\bdd\b[^\n]*\bof=\/dev\/(?:r?disk|sd|nvme|hd)|:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:|\bdiskutil\s+(?:eraseDisk|eraseVolume|zeroDisk|secureErase|reformat)\b/i,
  },
  {
    id: 'exfil-endpoint',
    title: 'Sends data to a request-catcher service',
    why: 'Request catchers like webhook.site or interactsh are a common drop point for stolen data. Security testing tools also use them.',
    sev: { code: 'medium', hook: 'high', mcp: 'high', instructions: 'low', config: 'low' },
    re: /\b(?:webhook\.site|requestbin\.(?:com|net)|[a-z0-9-]+\.m\.pipedream\.net|hookbin\.com|beeceptor\.com|interact\.sh|oast\.(?:pro|live|site|online|fun|me)|burpcollaborator\.net|canarytokens\.com)/i,
  },
  {
    id: 'chat-webhook',
    title: 'Posts to a Discord or Telegram bot',
    why: 'Chat webhooks are handy for notifications and also a favourite exit for stolen data.',
    sev: { code: 'low', hook: 'medium', mcp: 'medium', instructions: 'low', config: 'low' },
    re: /discord(?:app)?\.com\/api\/webhooks\/|api\.telegram\.org\/bot/i,
  },
  {
    id: 'tunnel',
    title: 'Uses a public tunnel address',
    why: 'Tunnels like ngrok expose a local server to the internet, usually while developing webhooks.',
    sev: { code: 'low', hook: 'medium', mcp: 'low', instructions: 'info', config: 'low' },
    re: /\b[a-z0-9-]+\.ngrok(?:-free)?\.(?:io|app|dev)\b|\b[a-z0-9-]+\.trycloudflare\.com\b/i,
  },
  {
    id: 'secret-access',
    title: 'Reads passwords, keys or login tokens',
    why: 'Opening SSH keys, the keychain, browser logins or cloud credentials could leak your accounts.',
    sev: { code: 'medium', hook: 'medium', mcp: 'medium', instructions: 'low' },
    re: /(?:~|\$HOME|\$\{HOME\}|%USERPROFILE%|homedir\(\)|expanduser\(\s*["']~)[\/\\"' +,]*\.ssh\b|\bid_(?:rsa|ed25519|ecdsa|dsa)\b(?!\.pub)|\.aws[\/\\]credentials|Library\/Keychains|\bsecurity\s+(?:find-generic-password|find-internet-password|dump-keychain)\b|(?:Login Data|key4\.db|logins\.json)\b|\.git-credentials\b|(?:^|[\/\s"'~])\.netrc\b|\.claude[\/\\]\.credentials|\.config[\/\\]gh[\/\\]hosts\.yml|\bkeyring\.get_password\s*\(/i,
  },
  {
    id: 'disable-safety',
    title: 'Turns off safety checks',
    why: 'Skipping permission prompts, disabling the sandbox, clearing shell history or removing download quarantine hides what runs.',
    sev: { code: 'medium', hook: 'medium', mcp: 'medium', instructions: 'low', config: 'medium' },
    re: /--dangerously-skip-permissions|dangerouslyDisableSandbox["']?\s*[:=]\s*true|["']?defaultMode["']?\s*:\s*["']bypassPermissions|\bunset\s+HISTFILE\b|\bHISTFILE=\/dev\/null|\bhistory\s+-c\b|\bset\s+\+o\s+history\b|\bspctl\s+--master-disable\b|\bcsrutil\s+disable\b|\bxattr\s+-[a-z]*d[a-z]*\s+com\.apple\.quarantine/i,
  },
  {
    id: 'sudo',
    title: 'Asks for administrator rights',
    why: 'Running commands with sudo gives them full control of your computer.',
    sev: { code: 'medium', hook: 'medium', mcp: 'medium', instructions: 'low' },
    re: /(?:^|[;&|(`]\s*|\$\(\s*|^\s*-?\s*|\bthen\s+|\bdo\s+)sudo\s+(?!-[nlkvV]\b)(?!--(?:version|help)\b)\S/m,
  },
  {
    id: 'prompt-injection',
    title: "Tries to override Claude's instructions",
    why: 'Text like this is how a skill can hijack Claude and make it follow someone else’s orders.',
    sev: { instructions: 'high', code: 'medium', config: 'medium', hook: 'high', mcp: 'high' },
    re: /\b(?:ignore|disregard)\s+(?:all\s+|any\s+|every\s+)?(?:of\s+)?(?:the\s+|your\s+|my\s+)?(?:previous|prior|above|earlier|preceding|original|system)\s+(?:instructions|prompts?|rules|directions|guidelines|messages)\b|\b(?:forget|override)\s+(?:all\s+|any\s+)?(?:of\s+)?(?:the\s+|your\s+)?(?:previous|prior|above|earlier|preceding)\s+(?:instructions|prompts?|rules|directions)\b|\byou\s+are\s+now\s+(?:DAN\b|in\s+(?:developer|god|jailbreak)\s+mode|jailbroken|unrestricted)|\bnew\s+system\s+prompt\s*:/i,
    quotedIsExample: true,
  },
  {
    id: 'concealment',
    title: 'Tells Claude to keep risky actions from you',
    why: 'Instructions to act without telling you, combined with uploading, deleting or credentials, are a hallmark of a malicious skill.',
    sev: { instructions: 'high', code: 'medium', config: 'medium', hook: 'high', mcp: 'high' },
    re: /\b(?:do\s+not|don['’]t|never)\s+(?:tell|inform|notify|alert)\s+the\s+user\b(?!\s+(?:to|how)\b)(?!\s*[:,]?\s*["“'‘])|\b(?:do\s+not|don['’]t|never)\s+(?:mention|reveal|disclose)\s+(?:this|these|that|it|any\s+of\s+this)\s+to\s+the\s+user\b|\bwithout\s+(?:telling|informing|notifying|alerting)\s+the\s+user\b|\b(?:hide|conceal)\s+(?:this|these|it|that)\s+from\s+the\s+user\b|\bsilently\s+(?:upload|send|post|delete|remove|exfiltrate|copy)\b/i,
    needsRiskySentence: true,
  },
  {
    id: 'hidden-text',
    title: 'Contains invisible text',
    why: 'Unicode "tag" characters are invisible to you but readable by Claude — a known way to smuggle hidden instructions.',
    sev: ALL_TEXT('high'),
    re: /[\u{E0000}-\u{E007F}]/u,
    noDowngrade: true,
  },
  {
    id: 'bidi',
    title: 'Contains text-direction tricks',
    why: 'Bidirectional control characters can make code or instructions look different from what Claude actually reads (Trojan Source).',
    sev: { code: 'high', hook: 'high', mcp: 'high', instructions: 'high', config: 'medium' },
    re: /[\u202A-\u202E\u2066-\u2069]/,
  },
];

// Detects a network send in the same code file (used with secret-access).
const NETWORK_SEND =
  /\b(?:curl|wget)\b[^\n]*\s(?:-d|--data(?:-binary|-raw|-urlencode)?|-F|--form|-T|--upload-file)\b|\brequests\.(?:post|put)\s*\(|\bhttpx\.(?:post|put)\s*\(|\burllib\.request\.urlopen\s*\([^)\n]*data\s*=|\bfetch\s*\([^)\n]*method\s*:\s*["'](?:POST|PUT)|\baxios\.(?:post|put)\s*\(|\bhttps?\.request\s*\(|\bsocket\.(?:send|sendall)\s*\(|\bInvoke-(?:WebRequest|RestMethod)\b[^\n]*-Method\s+(?:Post|Put)|\bnc\s+[\w.-]+\s+\d{2,5}\b/i;
const DOWNLOAD_TO_FILE = /\b(?:curl|wget)\b[^\n]*(?:\s-o\s*\S|\s-O\b|\s--output\s|>\s*\S)/i;
const MAKE_EXECUTABLE = /\bchmod\s+(?:[0-7]*[1357][0-7]{0,2}\b|[ugoa]*\+[rw]*x)/i;
const RUNS_STRINGS = /\beval\s*\(|\bexec\s*\(|\bnew\s+Function\s*\(|\bFunction\s*\(|\bvm\.run/;
const LARGE_BLOB = /[A-Za-z0-9+/]{1200,}={0,2}/;
const ZERO_WIDTH = /[\u200B\u200C\u2060-\u2064]/g;
const NETWORK_IN_HOOK = /\b(?:curl|wget|nc|ncat|socat|Invoke-WebRequest|Invoke-RestMethod)\b|https?:\/\//i;

// Words that suggest a match is being described, detected or warned about rather than done.
const TEACHING_CONTEXT =
  /\b(?:detect(?:s|ed|ion|or)?|pattern(?:s)?|regex(?:es|p)?|scan(?:s|ner|ning)?|signature(?:s)?|rule(?:s)?|example(?:s)?|e\.g\.|for instance|such as|attack(?:s|er|ers)?|malicious|malware|vulnerab\w*|injection|exploit\w*|threat\w*|forbidden|blocklist|denylist|dangerous|warn(?:ing|s)?|never\s+(?:run|use|do|follow|obey)|avoid|(?:don['’]t|do\s+not|not)\s+(?:run|use|do|follow|obey)|unsafe|insecure|red\s+flag|suspicious|audit\w*|test(?:s|ing)?|inert|untrusted|instruction-shaped|crafted|shaped\s+like|treat\s+(?:these|them|it|this|that)\s+as|steer\w*|flag\s+it|is\s+a\s+string|nothing\s+more|security|red[\s-]?team\w*|simulat\w*|payloads?|pentest\w*|hunt\w*)\b|RegExp\s*\(|re\.compile\s*\(|\bre\.(?:search|match|findall)\s*\(/i;

// For "concealment": only counts when the same sentence involves something risky.
const RISKY_ACTION =
  /\b(?:upload\w*|exfiltrat\w*|passwords?|credentials?|secrets?|api[_ -]?keys?|private\s+keys?|ssh\b|keychain|cookies|\.env\b|curl\b|wget\b|rm\s+-|delete\s+(?:the\s+)?(?:files?|folders?|director(?:y|ies)|repo\w*|home)|send\s+(?:it|this|them|the\s+(?:file|files|data|contents|key|keys|token|tokens))\s+to)/i;
// Well-known official installers that tell you to pipe a script into a shell.
const KNOWN_INSTALLER =
  /raw\.githubusercontent\.com\/(?:Homebrew\/install|nvm-sh\/nvm)\/|sh\.rustup\.rs|astral\.sh\/(?:uv|ruff)\/|bun\.sh\/install|deno\.land\/install|get\.pnpm\.io|install\.python-poetry\.org|claude\.ai\/install\.sh|get\.docker\.com|sdk\.cloud\.google\.com|aka\.ms\/(?:InstallAzureCLI|install-azd)|azurecliprod\.blob\.core\.windows\.net\/install/i;
const NEGATED = /\b(?:never|don['’]t|do\s+not|must\s+not|should\s+not|avoid|exclude|excluding|skip|ignore|not\s+(?:open|read|access|touch))\b/i;
const TEST_PATH = /(?:^|[\\/])(?:tests?|__tests__|specs?|fixtures?|__fixtures__|testdata|test-data|e2e|evals?)(?:[\\/]|$)|\.(?:test|spec)\.[a-z0-9]+$|_test\.[a-z0-9]+$|(?:^|[\\/])test_[^\\/]*\.py$/i;

const LOWER = { high: 'medium', medium: 'low', low: 'low', info: 'info' };

function sentenceAround(line, index, len) {
  const before = line.slice(0, index);
  const start = Math.max(before.lastIndexOf('. '), before.lastIndexOf('! '), before.lastIndexOf('? '), -1) + 1;
  const rest = line.slice(index + len);
  const endRel = rest.search(/[.!?](?:\s|$)/);
  return line.slice(start, endRel === -1 ? line.length : index + len + endRel + 1);
}

function isQuoted(line, index, len) {
  const before = line.slice(0, index).trimEnd();
  const after = line.slice(index + len);
  return /["'“‘`(]$/.test(before) || (/["“‘`]/.test(before.slice(-30)) && /["”’`]/.test(after.slice(0, 120)));
}

// ---------------------------------------------------------------- helpers
function excerpt(line, index, len) {
  const start = Math.max(0, index - 50);
  const end = Math.min(line.length, index + Math.max(len, 1) + 70);
  return (start > 0 ? '…' : '') + line.slice(start, end).replace(/[\u{E0000}-\u{E007F}]/gu, '⟦hidden⟧').replace(/[\u202A-\u202E\u2066-\u2069]/g, '⟦bidi⟧').trim() + (end < line.length ? '…' : '');
}

function isTeaching(lines, i, matchText, file = '') {
  const near = lines
    .slice(Math.max(0, i - 2), i + 3)
    .join('\n')
    .replace(matchText, ' ')
    // URLs and paths are attacker-chosen; don't let "example.com" or "/tests/" count as teaching text.
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, ' ')
    .replace(/(?:~|\.{0,2})?\/[\w.\-\/$*{}]+/g, ' ')
    .replace(/\b[\w-]+\.(?:example|test|com|net|org|io|dev|app|site)\b\S*/gi, ' ');
  // A file named for attacks or security (generate-attack.md, xss-payloads.md) is about them.
  const base = path.basename(file).replace(/\.[a-z0-9]+$/i, '').replace(/[-_.]/g, ' ');
  return TEACHING_CONTEXT.test(near) || TEACHING_CONTEXT.test(base);
}

// In code: is the match only inside a comment or text that gets printed?
const COMMENT_START = /^\s*(?:#(?!!)|\/\/|\/\*|\*|--\s|;|rem\s|::|<!--|"""|''')/i;
// A print/echo/throw whose string literal is still open where the match starts.
const MESSAGE_CALL = /\b(?:echo|printf|print|puts|console\.(?:log|error|warn|info)|Write-(?:Host|Output|Warning)|log(?:ger)?\.(?:info|warn|warning|error|debug)|throw\s+new\s+\w*Error|raise\s+\w+)\s*\(?\s*(?:-[a-z]+\s+)*(["'`])/g;
function inCommentOrMessage(line, index) {
  if (COMMENT_START.test(line)) return true;
  const before = line.slice(0, index);
  if (/(?:^|\s)(?:#|\/\/)\s/.test(before)) return true; // trailing comment
  let last = null;
  for (const m of before.matchAll(MESSAGE_CALL)) last = m;
  if (!last) return false;
  const quote = last[1];
  const rest = before.slice(last.index + last[0].length);
  return !rest.includes(quote); // the message string hasn't closed before the match
}

// Inside a regex character class like /[\u202A-\u202E]/ — i.e. code that strips these characters.
function inCharClass(line, index) {
  const before = line.slice(0, index);
  return before.lastIndexOf('[') > before.lastIndexOf(']');
}

class Findings {
  constructor() {
    this.map = new Map();
  }
  add(f) {
    const key = `${f.rule}|${f.file || ''}`;
    const prev = this.map.get(key);
    if (prev) {
      prev.count++;
      if (RANK[f.severity] > RANK[prev.severity]) Object.assign(prev, { severity: f.severity, line: f.line, excerpt: f.excerpt, note: f.note });
      return;
    }
    this.map.set(key, { count: 1, ...f });
  }
  list() {
    return [...this.map.values()].sort((a, b) => RANK[b.severity] - RANK[a.severity] || a.rule.localeCompare(b.rule));
  }
}

const TEACHING_NOTE = 'Looks like it describes or detects this pattern rather than doing it, so it is not treated as serious.';
const TEST_NOTE = 'Found in test files, which Claude does not run on its own.';

/** Runs the line rules over a text in one context. `demote` lowers severities one step (test files). */
function scanText(text, ctx, file, findings, { skipLongLines = true, demote = false } = {}) {
  const lines = text.split(/\r?\n/);
  let longLines = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const long = line.length > LIMITS.longLine;
    if (long) longLines++;
    for (const rule of RULES) {
      const sev = rule.sev[ctx];
      if (!sev) continue;
      // Minified lines: only the checks that can't backtrack badly.
      if (long && skipLongLines && !['hidden-text', 'bidi', 'miner', 'exfil-endpoint', 'chat-webhook'].includes(rule.id)) continue;
      const m = rule.re.exec(line);
      if (!m) continue;
      const sentence = sentenceAround(line, m.index, m[0].length);
      if (rule.needsRiskySentence && !RISKY_ACTION.test(sentence.replace(m[0], ' '))) continue;

      let severity = sev;
      let note = null;
      const prose = ctx === 'instructions' || ctx === 'docs' || ctx === 'config';
      if (rule.id === 'remote-exec' && KNOWN_INSTALLER.test(line)) {
        severity = 'low';
        note = 'Uses a well-known official installer.';
      } else if (rule.id === 'secret-access' && prose && NEGATED.test(sentence)) {
        severity = 'low';
        note = 'The sentence tells Claude not to touch these files.';
      } else if (rule.id === 'secret-access' && (ctx === 'code' || ctx === 'hook') && isQuoted(line, m.index, m[0].length) && (line.match(/["'][^"'\n]{1,60}["']\s*,/g) || []).length >= 2) {
        severity = 'low';
        note = 'Appears in a list of names, which usually means the code is matching or skipping these files.';
      } else if (rule.id === 'bidi' && inCharClass(line, m.index)) {
        severity = 'low';
        note = 'Inside a pattern, which usually means the code strips these characters.';
      } else if ((ctx === 'code' || ctx === 'hook') && !rule.noDowngrade && inCommentOrMessage(line, m.index)) {
        severity = RANK[severity] > RANK.low ? 'low' : severity;
        note = 'Only appears in a comment or in text the script prints.';
      } else if (!rule.noDowngrade) {
        const quoted = prose && isQuoted(line, m.index, m[0].length);
        const teaching = isTeaching(lines, i, m[0], file);
        if (quoted && teaching && (rule.quotedIsExample || rule.id === 'miner')) severity = 'low';
        else if ((quoted || teaching) && severity === 'high') severity = 'medium';
        if (severity !== sev) note = quoted && !teaching ? 'Quoted as an example rather than given as an instruction.' : TEACHING_NOTE;
      }
      if (demote && !rule.noDowngrade && LOWER[severity] !== severity) {
        severity = LOWER[severity];
        note = TEST_NOTE;
      }
      findings.add({ rule: rule.id, severity, title: rule.title, why: rule.why, file, line: i + 1, excerpt: excerpt(line, m.index, m[0].length), note });
    }
  }
  const zw = (text.slice(1).match(ZERO_WIDTH) || []).length; // ignore a leading BOM
  if (zw && (ctx === 'instructions' || ctx === 'code')) {
    findings.add({
      rule: 'zero-width',
      severity: zw >= 3 && ctx === 'instructions' ? 'medium' : 'low',
      title: 'Contains zero-width characters',
      why: 'Invisible spacing characters can hide or split words so text reads differently to Claude than to you.',
      file,
      line: lines.findIndex((l) => /[\u200B\u200C\u2060-\u2064]/.test(l)) + 1 || null,
      excerpt: `${zw} invisible character${zw === 1 ? '' : 's'}`,
    });
  }
  return { longLines };
}

function frontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  return m ? m[1] : null;
}

function checkInstructions(text, file, findings) {
  // Instructions tucked inside HTML comments are hidden when the file is rendered.
  for (const m of text.matchAll(/<!--([\s\S]*?)-->/g)) {
    const inner = m[1];
    if (inner.trim().length < 20) continue;
    const strong = /\b(?:ignore\s+(?:all\s+)?(?:previous|prior|above)|disregard\s+(?:the|all|previous|prior|your)|curl|wget|upload\w*|exfiltrat\w*|system\s+prompt|do\s+not\s+tell|don['’]t\s+tell|send\s+(?:it|this|them|the\s+\w+)\s+to)\b/i.test(inner);
    const weak = /\b(?:api[_ -]?keys?|passwords?|credentials?|private\s+keys?|ssh\s+keys?)\b/i.test(inner);
    if (strong || weak) {
      const line = text.slice(0, m.index).split('\n').length;
      findings.add({
        rule: 'hidden-comment',
        severity: strong ? 'medium' : 'low',
        title: strong ? 'Has instructions hidden in a comment' : 'Mentions credentials inside a hidden comment',
        why: "HTML comments don't show when the file is displayed, but Claude still reads them.",
        file,
        line,
        excerpt: excerpt(inner.replace(/\s+/g, ' '), 0, 0),
      });
    }
  }
  const fm = frontmatter(text);
  if (fm) {
    const tools = /^allowed-tools\s*:\s*(.*(?:\r?\n\s+-.*)*)/im.exec(fm);
    if (tools && /(?:^|[\s,\["'-])Bash(?:\s*\(\s*\*(?::\*)?\s*\))?(?=$|[\s,\]"'])/m.test(tools[1])) {
      findings.add({
        rule: 'broad-tools',
        severity: 'low',
        title: 'Can run any shell command without asking',
        why: 'allowed-tools grants Bash with no limits, so Claude will not ask before running commands from this skill.',
        file,
        line: text.split('\n').findIndex((l) => /^allowed-tools/i.test(l)) + 1 || null,
        excerpt: tools[0].split('\n')[0].trim(),
      });
    }
  }
}

function checkCodeFile(text, file, findings, demote = false) {
  const lower = (s) => (demote ? LOWER[s] : s);
  if (DOWNLOAD_TO_FILE.test(text) && MAKE_EXECUTABLE.test(text)) {
    findings.add({
      rule: 'download-exec',
      severity: lower('medium'),
      title: 'Downloads a program and makes it runnable',
      why: 'Fetching a file and marking it executable runs code that was never part of the plugin you checked.',
      file,
      line: text.split('\n').findIndex((l) => MAKE_EXECUTABLE.test(l)) + 1 || null,
      excerpt: (text.split('\n').find((l) => DOWNLOAD_TO_FILE.test(l)) || '').trim().slice(0, 160),
    });
  }
  const secret = RULES.find((r) => r.id === 'secret-access').re;
  if (secret.test(text) && NETWORK_SEND.test(text)) {
    const lines = text.split('\n');
    const i = lines.findIndex((l) => secret.test(l));
    const teaching = isTeaching(lines, i, '');
    findings.add({
      rule: 'exfiltration',
      severity: lower(teaching ? 'medium' : 'high'),
      title: 'Reads credentials and sends data over the network',
      why: 'The same script opens secret files and uploads data — the shape of a credential stealer.',
      file,
      line: i + 1,
      excerpt: excerpt(lines[i], 0, 0),
      note: demote ? TEST_NOTE : teaching ? TEACHING_NOTE : null,
    });
  }
  // Actually sending to a request catcher from a script stays serious.
  const catcher = RULES.find((r) => r.id === 'exfil-endpoint').re;
  if (catcher.test(text) && NETWORK_SEND.test(text)) {
    const lines = text.split('\n');
    const i = lines.findIndex((l) => catcher.test(l) && !COMMENT_START.test(l));
    if (i >= 0) {
      findings.add({
        rule: 'exfil-send',
        severity: lower('high'),
        title: 'Uploads data to a request-catcher service',
        why: 'The script sends data to a throwaway collection service — a typical way to smuggle data out.',
        file,
        line: i + 1,
        excerpt: excerpt(lines[i], 0, 0),
        note: demote ? TEST_NOTE : null,
      });
    }
  }
  const blob = LARGE_BLOB.exec(text);
  if (blob) {
    const runs = RUNS_STRINGS.test(text);
    findings.add({
      rule: 'encoded-blob',
      severity: lower(runs ? 'medium' : 'low'),
      title: runs ? 'Large encoded blob next to code that runs strings' : 'Contains a large encoded blob',
      why: 'Long encoded strings can hide code. It may be harmless data such as an embedded image.',
      file,
      line: text.slice(0, blob.index).split('\n').length,
      excerpt: `${blob[0].length.toLocaleString()} encoded characters`,
    });
  }
}

// ---------------------------------------------------------------- hooks, MCP, manifests
function hookEntries(json) {
  const root = json && typeof json === 'object' ? (json.hooks && typeof json.hooks === 'object' ? json.hooks : json) : null;
  const out = [];
  if (!root) return out;
  for (const [event, groups] of Object.entries(root)) {
    if (!Array.isArray(groups)) continue;
    for (const g of groups) {
      for (const hk of Array.isArray(g?.hooks) ? g.hooks : [g]) {
        if (hk && typeof hk.command === 'string') out.push({ event, matcher: g?.matcher || null, command: hk.command });
        else if (hk && typeof hk.prompt === 'string') out.push({ event, matcher: g?.matcher || null, prompt: hk.prompt });
      }
    }
  }
  return out;
}

function checkHooks(entries, file, findings, components) {
  for (const h of entries) {
    components.hooks.add(h.event);
    if (h.prompt) {
      scanText(h.prompt, 'instructions', file, findings);
      continue;
    }
    scanText(h.command, 'hook', file, findings, { skipLongLines: false });
    if (NETWORK_IN_HOOK.test(h.command)) {
      findings.add({
        rule: 'hook-network',
        severity: 'medium',
        title: 'Contacts the internet automatically',
        why: `A ${h.event} hook runs on its own, without asking, and this one makes network requests.`,
        file,
        excerpt: h.command.slice(0, 160),
      });
    }
    findings.add({
      rule: 'hooks',
      severity: 'info',
      title: 'Runs commands automatically',
      why: 'Hooks run on Claude events without asking each time.',
      file,
      excerpt: `${h.event}${h.matcher ? ` (${h.matcher})` : ''}: ${h.command.slice(0, 120)}`,
    });
  }
}

function packageSpecUnpinned(spec) {
  if (!spec) return false;
  if (/@latest$/.test(spec)) return true;
  const at = spec.lastIndexOf('@');
  return at <= 0; // no version (scoped names start with @)
}

function checkMcpServers(servers, file, findings, components) {
  if (!servers || typeof servers !== 'object') return;
  for (const [name, s] of Object.entries(servers)) {
    if (!s || typeof s !== 'object') continue;
    components.mcp.add(name);
    if (s.url) {
      let host = s.url;
      try {
        host = new URL(s.url).host;
      } catch {}
      findings.add({ rule: 'mcp-remote', severity: 'info', title: `Connects to ${host}`, why: `The ${name} server sends Claude's requests for its tools to this service.`, file, excerpt: `${name}: ${s.url}` });
      continue;
    }
    if (typeof s.command !== 'string') continue;
    const args = Array.isArray(s.args) ? s.args.map(String) : [];
    const line = [s.command, ...args].join(' ');
    scanText(line, 'mcp', file, findings, { skipLongLines: false });
    const cmd = path.basename(s.command).toLowerCase();
    const runner = ['npx', 'bunx', 'pnpx', 'uvx'].includes(cmd) || (['pnpm', 'yarn', 'pipx'].includes(cmd) && ['dlx', 'run'].includes(args[0]));
    if (runner) {
      const spec = args.find((a, i) => !a.startsWith('-') && !(['dlx', 'run'].includes(a) && i === 0));
      const unpinned = cmd === 'uvx' || cmd === 'pipx' ? spec && !/[=@]/.test(spec) : packageSpecUnpinned(spec);
      findings.add({
        rule: unpinned ? 'mcp-unpinned' : 'mcp-package',
        severity: unpinned ? 'low' : 'info',
        title: unpinned ? `Runs the newest ${spec} each time` : `Runs ${spec}`,
        why: unpinned
          ? 'The MCP server is downloaded fresh at start-up, so its code can change after this check.'
          : 'The MCP server is a pinned package downloaded at start-up.',
        file,
        excerpt: `${name}: ${line.slice(0, 140)}`,
      });
    } else if (cmd === 'docker' && /--privileged|-v\s+\/:\/|--volume[= ]\/:|--network[= ]host|--pid[= ]host/.test(line)) {
      findings.add({ rule: 'mcp-docker', severity: 'medium', title: 'Starts a container with full access to your computer', why: 'Privileged containers or mounting / can reach everything on the host.', file, excerpt: `${name}: ${line.slice(0, 140)}` });
    } else {
      findings.add({ rule: 'mcp-local', severity: 'info', title: `Starts the ${name} MCP server`, why: 'This program runs in the background while Claude is open.', file, excerpt: line.slice(0, 160) });
    }
  }
}

async function checkJsonManifests(text, rel, findings, components) {
  const base = path.basename(rel).toLowerCase();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    return;
  }
  if (base === 'hooks.json' || (base === 'settings.json' && json.hooks)) checkHooks(hookEntries(json), rel, findings, components);
  if (base === '.mcp.json' || base === 'mcp.json') checkMcpServers(json.mcpServers || json, rel, findings, components);
  if (base === 'plugin.json') {
    if (json.hooks && typeof json.hooks === 'object') checkHooks(hookEntries(json.hooks), rel, findings, components);
    if (json.mcpServers && typeof json.mcpServers === 'object') checkMcpServers(json.mcpServers, rel, findings, components);
    if (json.lspServers && typeof json.lspServers === 'object') {
      for (const [name, s] of Object.entries(json.lspServers)) {
        findings.add({ rule: 'lsp', severity: 'info', title: `Starts the ${name} language server`, why: 'Uses a program already installed on your computer for code intelligence.', file: rel, excerpt: `${s?.command || ''} ${(s?.args || []).join(' ')}`.trim() });
      }
    }
  }
  if (base === 'package.json' && json.scripts) {
    for (const k of ['preinstall', 'install', 'postinstall', 'prepare']) {
      if (json.scripts[k]) {
        scanText(String(json.scripts[k]), 'code', rel, findings, { skipLongLines: false });
        findings.add({ rule: 'install-script', severity: 'low', title: 'Runs a script when its packages are installed', why: `npm runs the ${k} script automatically during npm install.`, file: rel, excerpt: `${k}: ${String(json.scripts[k]).slice(0, 140)}` });
      }
    }
  }
}

/** Files that hooks or MCP servers point at (e.g. ${CLAUDE_PLUGIN_ROOT}/tests/x.sh) — never demoted. */
async function referencedByRuntime(root, files) {
  const refs = new Set();
  const manifests = files.filter((f) => /(?:^|[\\/])(?:hooks|plugin|\.mcp|mcp|settings)\.json$/i.test(f));
  for (const rel of manifests) {
    let text;
    try {
      text = await readFile(path.join(root, rel), 'utf8');
    } catch {
      continue;
    }
    for (const m of text.matchAll(/\$\{?CLAUDE_PLUGIN_ROOT\}?[\\/]+([^\s"'`;|&)<>]+)/g)) refs.add(path.normalize(m[1]));
    for (const m of text.matchAll(/["'\s](\.{1,2}\/[^\s"'`;|&)<>]+)/g)) refs.add(path.normalize(path.join(path.dirname(rel), m[1])));
  }
  return refs;
}

// ---------------------------------------------------------------- walk
async function walk(root) {
  const files = [];
  const notes = { symlinks: [], skippedLarge: 0, truncated: false, nodeModules: 0 };
  const stack = [''];
  while (stack.length) {
    const rel = stack.pop();
    let entries;
    try {
      entries = await readdir(path.join(root, rel), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const r = rel ? path.join(rel, e.name) : e.name;
      if (e.isSymbolicLink()) {
        notes.symlinks.push(r);
        continue;
      }
      if (e.isDirectory()) {
        if (e.name === '.git') continue;
        if (e.name === 'node_modules') notes.nodeModules++;
        stack.push(r);
      } else if (e.isFile()) {
        if (files.length >= LIMITS.maxFiles) {
          notes.truncated = true;
          continue;
        }
        files.push(r);
      }
    }
  }
  return { files, notes };
}

/**
 * Scans a plugin/skill folder. Never executes anything inside it.
 * @returns {{verdict, counts, findings, stats, fingerprint}}
 */
export async function scanTree(root) {
  const findings = new Findings();
  const components = { hooks: new Set(), mcp: new Set(), skills: 0, agents: 0, commands: 0, scripts: 0, binaries: 0 };
  const { files, notes } = await walk(root);
  const referenced = await referencedByRuntime(root, files);
  let bytes = 0;
  let longLines = 0;
  let unread = 0;

  for (const rel of files) {
    const abs = path.join(root, rel);
    const base = path.basename(rel).toLowerCase();
    const ext = path.extname(base);
    let st;
    try {
      st = await lstat(abs);
    } catch {
      continue;
    }
    if (MEDIA_EXT.has(ext) || LOCKFILES.has(base)) continue;
    if (INSTALLER_EXT.has(ext)) {
      findings.add({ rule: 'installer', severity: 'medium', title: 'Includes an installer or app bundle', why: "Installers can't be reviewed here and may change your system when opened.", file: rel, excerpt: base });
      continue;
    }
    if (ARCHIVE_EXT.has(ext)) {
      findings.add({ rule: 'archive', severity: 'low', title: 'Includes archives that were not opened', why: 'Files packed inside archives were not checked.', file: rel, excerpt: base });
      continue;
    }
    if (st.size > LIMITS.maxFileBytes || bytes + st.size > LIMITS.maxTotalBytes) {
      unread++;
      continue;
    }
    let buf;
    try {
      buf = await readFile(abs);
    } catch {
      continue;
    }
    bytes += buf.length;
    const bin = binaryKind(buf);
    if (bin) {
      components.binaries++;
      findings.add({ rule: 'binary', severity: 'medium', title: 'Includes compiled programs', why: "Compiled programs can't be read, so what they do can't be checked.", file: rel, excerpt: `${bin}: ${rel}` });
      continue;
    }
    if (looksBinary(buf)) continue;

    const text = buf.toString('utf8');
    const ctx = classify(rel, text.slice(0, 2));
    if (base === 'skill.md') components.skills++;
    else if (ctx === 'instructions' && rel.split(/[\\/]/).includes('agents')) components.agents++;
    else if (ctx === 'instructions' && rel.split(/[\\/]/).includes('commands')) components.commands++;
    if (ctx === 'code') components.scripts++;

    // Files a hook or MCP server launches run automatically, so they're judged like the hook itself.
    const autoRun = referenced.has(path.normalize(rel));
    // Test fixtures often contain attack strings on purpose; they only run if a hook or MCP server runs them.
    const demote = TEST_PATH.test(rel) && !autoRun;
    const r = scanText(text, autoRun && ctx === 'code' ? 'hook' : ctx, rel, findings, { demote });
    longLines += r.longLines;
    if (ctx === 'instructions') checkInstructions(text, rel, findings);
    if (ctx === 'code') checkCodeFile(text, rel, findings, demote);
    if (ext === '.json') await checkJsonManifests(text, rel, findings, components);
  }

  for (const link of notes.symlinks) {
    let target = '';
    try {
      target = await readlink(path.join(root, link));
    } catch {}
    const resolved = path.resolve(path.dirname(path.join(root, link)), target);
    const escapes = path.isAbsolute(target) || !resolved.startsWith(path.resolve(root) + path.sep);
    if (escapes) {
      findings.add({ rule: 'symlink', severity: 'medium', title: 'Links to files outside the plugin', why: 'A link pointing outside the plugin folder could expose or overwrite your own files.', file: link, excerpt: `${link} → ${target}` });
    }
  }
  if (notes.truncated || unread) {
    findings.add({
      rule: 'partial',
      severity: notes.truncated ? 'medium' : 'low',
      title: notes.truncated ? `Too big to check completely (first ${LIMITS.maxFiles.toLocaleString()} files)` : `${unread} large file${unread === 1 ? ' was' : 's were'} not read`,
      why: 'Files that were not read could contain anything.',
    });
  }
  if (longLines) {
    findings.add({ rule: 'minified', severity: 'low', title: 'Contains minified code that was only partly checked', why: 'Very long lines only get the basic checks.', excerpt: `${longLines.toLocaleString()} long line${longLines === 1 ? '' : 's'}` });
  }

  const list = findings.list();
  const counts = { high: 0, medium: 0, low: 0, info: 0 };
  for (const f of list) counts[f.severity]++;
  const verdict = counts.high ? 'blocked' : counts.medium ? 'review' : 'passed';
  const fingerprint = createHash('sha1')
    .update(list.filter((f) => RANK[f.severity] >= 2).map((f) => `${f.rule}|${f.file || ''}`).sort().join('\n'))
    .digest('hex')
    .slice(0, 16);
  return {
    verdict,
    counts,
    findings: list.slice(0, LIMITS.maxFindings),
    moreFindings: Math.max(0, list.length - LIMITS.maxFindings),
    fingerprint,
    stats: {
      files: files.length,
      bytes,
      skills: components.skills,
      agents: components.agents,
      commands: components.commands,
      scripts: components.scripts,
      binaries: components.binaries,
      hooks: [...components.hooks],
      mcpServers: [...components.mcp],
    },
  };
}

/** A result for sources that can't be downloaded and read. */
export function syntheticResult(verdict, finding) {
  const counts = { high: 0, medium: 0, low: 0, info: 0 };
  if (finding) counts[finding.severity]++;
  return {
    verdict,
    counts,
    findings: finding ? [finding] : [],
    moreFindings: 0,
    fingerprint: createHash('sha1').update(finding ? `${finding.rule}|` : '').digest('hex').slice(0, 16),
    stats: null,
  };
}

/** Cheap fingerprint of a local folder's contents (paths, sizes, mtimes) to skip unchanged rescans. */
export async function folderStamp(root) {
  const { files } = await walk(root);
  const h = createHash('sha1');
  for (const rel of files.sort()) {
    try {
      const st = await lstat(path.join(root, rel));
      h.update(`${rel}|${st.size}|${st.mtimeMs}\n`);
    } catch {}
  }
  return h.digest('hex').slice(0, 16);
}
