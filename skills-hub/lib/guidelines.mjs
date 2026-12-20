/**
 * Keeps Skills Hub's skill-writing rules current with Anthropic's published guidance.
 *
 * Fetches a fixed list of official pages (Markdown), pulls out the exact limits and the
 * authoring checklist with plain pattern matching, and records which sections changed.
 * Nothing fetched is ever executed. Extracted numbers are bounds-checked; anything that
 * can't be read falls back to the built-in values below.
 */
import { createHash } from 'node:crypto';

const UA = 'skills-hub-local';

/** Official sources only. Each is fetched as Markdown. */
export const SOURCES = [
  {
    id: 'best-practices',
    title: 'Skill authoring best practices',
    url: 'https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices.md',
    page: 'https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices',
  },
  {
    id: 'claude-code',
    title: 'Claude Code: extend Claude with skills',
    url: 'https://code.claude.com/docs/en/skills.md',
    page: 'https://code.claude.com/docs/en/skills',
  },
  {
    id: 'spec',
    title: 'Agent Skills specification',
    url: 'https://agentskills.io/specification.md',
    page: 'https://agentskills.io/specification',
  },
  {
    id: 'overview',
    title: 'Agent Skills overview and security',
    url: 'https://platform.claude.com/docs/en/agents-and-tools/agent-skills/overview.md',
    page: 'https://platform.claude.com/docs/en/agents-and-tools/agent-skills/overview',
  },
];

/** Built-in values (from the docs as of December 2026), used when a page can't be read. */
export const DEFAULT_FACTS = {
  nameMax: 64,
  descMax: 1024,
  listingMax: 1536,
  compatMax: 500,
  bodyLines: 500,
  bodyTokens: 5000,
  refTocLines: 100,
  reservedWords: ['anthropic', 'claude'],
  reservedNames: ['synced', 'anthropic-skills', 'ship', 'ship-local', 'steward'],
  knownFields: [
    'name', 'description', 'when_to_use', 'argument-hint', 'arguments', 'disable-model-invocation',
    'user-invocable', 'allowed-tools', 'disallowed-tools', 'model', 'effort', 'context', 'agent',
    'background', 'hooks', 'paths', 'shell', 'metadata', 'license', 'compatibility',
  ],
  portableFields: ['name', 'description', 'license', 'compatibility', 'metadata', 'allowed-tools'],
};

export const DEFAULT_CHECKLIST = [
  'Description is specific and includes key terms',
  'Description includes both what the Skill does and when to use it',
  'SKILL.md body is under 500 lines',
  'Additional details are in separate files (if needed)',
  'No time-sensitive information (or in "old patterns" section)',
  'Consistent terminology throughout',
  'Examples are concrete, not abstract',
  'File references are one level deep',
  'Progressive disclosure used appropriately',
  'Workflows have clear steps',
  'Scripts solve problems rather than defer to Claude',
  'Error handling is explicit and helpful',
  'No "voodoo constants" (all values justified)',
  'Required packages listed in instructions and verified as available',
  'No Windows-style paths (all forward slashes)',
  'Validation/verification steps for critical operations',
  'Feedback loops included for quality-critical tasks',
  'At least three evaluations created',
  'Tested with Haiku, Sonnet, and Opus',
  'Tested with real usage scenarios',
];

const BOUNDS = {
  nameMax: [16, 256],
  descMax: [100, 10_000],
  listingMax: [200, 20_000],
  compatMax: [50, 5_000],
  bodyLines: [50, 5_000],
  bodyTokens: [500, 100_000],
  refTocLines: [20, 2_000],
};

const num = (s) => Number(String(s).replace(/,/g, ''));
const hash = (s) => createHash('sha256').update(s).digest('hex').slice(0, 16);

/** Strips the docs sites' agent-instructions frontmatter so it never reaches a prompt. */
function cleanDoc(text) {
  return String(text)
    .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '')
    .replace(/^> ## Documentation Index[\s\S]*?\n\n/m, '')
    .replace(/[\u{E0000}-\u{E007F}\u202A-\u202E\u2066-\u2069\u200B-\u200D\u2060]/gu, '');
}

function headings(text) {
  return text
    .split('\n')
    .filter((l) => /^#{2,3} \S/.test(l))
    .map((l) => l.replace(/^#+\s*/, '').trim())
    .slice(0, 200);
}

function section(text, startRe, endRe = /^## /m) {
  const m = startRe.exec(text);
  if (!m) return '';
  const rest = text.slice(m.index + m[0].length);
  const end = rest.search(endRe);
  return end === -1 ? rest : rest.slice(0, end);
}

/** Pulls exact limits and lists out of the fetched docs. Returns { facts, checklist, notes }. */
export function extractFacts(docs) {
  const facts = structuredClone(DEFAULT_FACTS);
  const found = {};
  const notes = [];
  const set = (key, value, from) => {
    const [lo, hi] = BOUNDS[key] || [];
    if (lo != null && !(value >= lo && value <= hi)) return notes.push(`Ignored an out-of-range value for ${key} (${value}).`);
    facts[key] = value;
    found[key] = from;
  };

  const bp = docs['best-practices'] || '';
  const cc = docs['claude-code'] || '';
  const spec = docs.spec || '';

  // name / description limits from the best-practices "YAML frontmatter" note
  const nameBlock = /`name`:\s*([\s\S]{0,400}?)`description`:/.exec(bp);
  if (nameBlock) {
    const m = /Maximum ([\d,]+) characters/.exec(nameBlock[1]);
    if (m) set('nameMax', num(m[1]), 'best-practices');
  }
  const descBlock = /`description`:\s*([\s\S]{0,400}?)(?:For complete|<\/Note>|\n\n\S)/.exec(bp);
  if (descBlock) {
    const m = /Maximum ([\d,]+) characters/.exec(descBlock[1]);
    if (m) set('descMax', num(m[1]), 'best-practices');
  }
  const reserved = /reserved words:\s*((?:`[^`]+`(?:,\s*|\s+and\s+)?)+)/i.exec(bp);
  if (reserved) {
    const words = [...reserved[1].matchAll(/`([^`]+)`/g)].map((x) => x[1].toLowerCase()).filter((w) => /^[a-z0-9-]{2,30}$/.test(w));
    if (words.length) {
      facts.reservedWords = [...new Set(words)];
      found.reservedWords = 'best-practices';
    }
  }
  const lines = /Keep (?:the )?`?SKILL\.md`?(?: body)? under (\d[\d,]*) lines/i.exec(bp) || /Keep (?:the )?`?SKILL\.md`?(?: body)? under (\d[\d,]*) lines/i.exec(cc);
  if (lines) set('bodyLines', num(lines[1]), 'best-practices');
  const toc = /reference files longer than (\d[\d,]*) lines/i.exec(bp);
  if (toc) set('refTocLines', num(toc[1]), 'best-practices');

  // Claude Code: listing cap and the full field table
  const listing = /truncated at ([\d,]+) characters/i.exec(cc);
  if (listing) set('listingMax', num(listing[1]), 'claude-code');
  const fmSection = section(cc, /^#{2,4} Frontmatter reference\s*$/m, /^#{2,3} (?!Frontmatter)/m) || cc;
  const fields = [...fmSection.matchAll(/^\|\s*`([a-z][a-z_-]*)`\s*\|/gm)].map((x) => x[1]);
  const uniqueFields = [...new Set(fields)];
  if (uniqueFields.includes('name') && uniqueFields.includes('description') && uniqueFields.length >= 5 && uniqueFields.length <= 80) {
    facts.knownFields = uniqueFields;
    found.knownFields = 'claude-code';
  } else if (cc) notes.push("Couldn't read the frontmatter field table from the Claude Code docs; using the built-in list.");

  // Spec: portable fields and limits
  const specFm = section(spec, /^### Frontmatter\s*$/m, /^#### /m);
  const portable = [...specFm.matchAll(/^\|\s*`([a-z][a-z_-]*)`\s*\|\s*(?:Yes|No)\s*\|/gm)].map((x) => x[1]);
  if (portable.includes('name') && portable.includes('description') && portable.length <= 30) {
    facts.portableFields = [...new Set(portable)];
    found.portableFields = 'spec';
  }
  const compat = /`compatibility`[^\n]*?Max (\d[\d,]*) characters/i.exec(spec) || /up to (\d[\d,]*) characters/i.exec(cc);
  if (compat) set('compatMax', num(compat[1]), 'spec');
  const tokens = /(\d[\d,]*) tokens recommended/i.exec(spec);
  if (tokens) set('bodyTokens', num(tokens[1]), 'spec');

  // The authoring checklist, verbatim
  const cl = section(bp, /^## Checklist for effective Skills\s*$/m);
  const checklist = [...cl.matchAll(/^\s*[*-] \[ \] (.+)$/gm)]
    .map((x) => x[1].replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/`/g, '').trim())
    .filter((s) => s.length > 3 && s.length < 200);

  return { facts, found, checklist: checklist.length >= 5 ? checklist : DEFAULT_CHECKLIST, checklistFromDocs: checklist.length >= 5, notes };
}

async function fetchDoc(src) {
  const res = await fetch(src.url, { headers: { 'User-Agent': UA, Accept: 'text/markdown, text/plain;q=0.9' }, signal: AbortSignal.timeout(30_000), redirect: 'follow' });
  if (!res.ok) throw new Error(`${src.title}: HTTP ${res.status}`);
  const type = res.headers.get('content-type') || '';
  if (!/markdown|text\/plain/i.test(type)) throw new Error(`${src.title}: expected Markdown, got ${type || 'unknown'}`);
  const text = await res.text();
  if (text.length > 1_000_000) throw new Error(`${src.title}: unexpectedly large`);
  return cleanDoc(text);
}

/**
 * Fetches every source, compares with the previous run and re-extracts the rules.
 * `prev` is the stored guidelines state (or null). Returns { state, docs, changed }.
 * `docs` holds the cleaned text of each source (kept in memory for AI summaries only).
 */
export async function refreshGuidelines(prev) {
  const now = new Date().toISOString();
  const docs = {};
  const sources = [];
  const changes = [];
  const errors = [];
  for (const src of SOURCES) {
    const old = prev?.sources?.find((s) => s.id === src.id);
    try {
      const text = await fetchDoc(src);
      docs[src.id] = text;
      const h = hash(text);
      const heads = headings(text);
      const changedNow = Boolean(old?.hash && old.hash !== h);
      if (changedNow) {
        const before = new Set(old.headings || []);
        const after = new Set(heads);
        changes.push({
          at: now,
          source: src.id,
          title: src.title,
          added: heads.filter((x) => !before.has(x)).slice(0, 20),
          removed: (old.headings || []).filter((x) => !after.has(x)).slice(0, 20),
        });
      }
      sources.push({ id: src.id, title: src.title, page: src.page, hash: h, headings: heads, fetchedAt: now, changedAt: changedNow ? now : old?.changedAt || now, chars: text.length });
    } catch (e) {
      errors.push(e.message);
      if (old) sources.push(old);
    }
  }
  const { facts, found, checklist, checklistFromDocs, notes } = extractFacts(docs);
  const changed = changes.length > 0 || !prev?.checkedAt;
  const state = {
    checkedAt: now,
    sources,
    facts: Object.keys(docs).length ? facts : prev?.facts || DEFAULT_FACTS,
    found: Object.keys(docs).length ? found : prev?.found || {},
    checklist: Object.keys(docs).length ? checklist : prev?.checklist || DEFAULT_CHECKLIST,
    checklistFromDocs: Object.keys(docs).length ? checklistFromDocs : Boolean(prev?.checklistFromDocs),
    notes,
    errors,
    history: [...changes, ...(prev?.history || [])].slice(0, 30),
    digest: prev?.digest || null,
  };
  return { state, docs, changed };
}

/** Plain-text summary for prompts when no AI digest exists yet. */
export function rulesDigest(g) {
  const f = g?.facts || DEFAULT_FACTS;
  return [
    `name: at most ${f.nameMax} characters; lowercase letters, numbers and single hyphens; no ${f.reservedWords.join(' or ')}.`,
    `description: at most ${f.descMax} characters (description plus when_to_use is cut at ${f.listingMax} in Claude Code's skill list); third person; says what it does and when to use it.`,
    `SKILL.md body under ${f.bodyLines} lines and about ${f.bodyTokens.toLocaleString('en')} tokens; move detail into reference files linked one level deep.`,
    `Reference files over ${f.refTocLines} lines start with a contents list.`,
    `Frontmatter fields Claude Code reads: ${f.knownFields.join(', ')}.`,
    `Portable skills (claude.ai, the API) may only use: ${f.portableFields.join(', ')}.`,
  ];
}

export function isDue(g, days = 7) {
  return !g?.checkedAt || Date.now() - Date.parse(g.checkedAt) >= days * 86_400_000;
}
