'use strict';

const TOKEN = document.querySelector('meta[name="hub-token"]').content;
const PAGE = 50;
const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
const whole = new Intl.NumberFormat('en');

const ui = {
  data: null,
  view: null,
  filter: {}, // view -> value
  sort: {}, // view -> sort key
  q: '',
  shown: PAGE,
  unchecked: false, // also show skills not security-checked yet
  rows: new Map(), // row id -> { busy, busyId, busyLabel, lines, choices, opened, secOpen, full }
  byId: new Map(), // marketplace id -> item
};

const $ = (s) => document.querySelector(s);

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid);
  return el;
}

async function api(path, body) {
  const opts = body
    ? { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hub-Token': TOKEN }, body: JSON.stringify(body) }
    : {};
  let res;
  try {
    res = await fetch(path, opts);
  } catch {
    throw new Error("Skills Hub isn't running. Start it again, then reload this page.");
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* not JSON */
  }
  if (!res.ok) throw new Error(data?.error || `Request failed (${res.status}).`);
  return data;
}

// ---------------------------------------------------------------- dates + labels
function dayDiff(iso) {
  const d = new Date(iso);
  const a = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const n = new Date();
  const b = new Date(n.getFullYear(), n.getMonth(), n.getDate());
  return Math.round((a - b) / 86_400_000);
}
function when(iso) {
  if (!iso) return 'never';
  const d = new Date(iso);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const diff = dayDiff(iso);
  if (diff === 0) return `today at ${time}`;
  if (diff === -1) return `yesterday at ${time}`;
  if (diff === 1) return `tomorrow at ${time}`;
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}
function dateOnly(iso) {
  if (!iso) return '';
  const diff = dayDiff(iso);
  if (diff === 0) return 'today';
  if (diff === -1) return 'yesterday';
  if (diff > -7 && diff < 0) return `${-diff} days ago`;
  const d = new Date(iso);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString([], { month: 'short', day: 'numeric', year: sameYear ? undefined : 'numeric' });
}
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : 'Other');
const plural = (n, one, many = one + 's') => `${whole.format(n)} ${n === 1 ? one : many}`;
const REVIEW_LABEL = { anthropic: 'Built by Anthropic', partner: 'Partner reviewed', none: 'Not reviewed' };
const SEV_LABEL = { high: 'Serious', medium: 'Warning', low: 'Note', info: 'What it does' };
const VERDICT_LABEL = { passed: 'Passed', review: 'Has warnings', blocked: 'Blocked', unchecked: 'Not checked yet', error: "Couldn't check" };

const verdictOf = (x) => x.security?.verdict || 'unchecked';
const isInstalled = (x) => (x.kind === 'directory' && x.installId ? Boolean(ui.byId.get(x.installId)?.installed) : Boolean(x.installed));
const listable = (x) => verdictOf(x) !== 'blocked';
const nameOf = (x) => (x.kind === 'github' ? x.repo : x.title || x.name);

// ---------------------------------------------------------------- views
const VIEWS = {
  new: {
    label: 'New',
    title: 'New since you started tracking',
    noun: 'new skills',
    items: (d) => [...d.marketplace, ...d.directory.filter((x) => !x.installId)].filter((x) => x.isNew && listable(x)),
    sorts: [['newest', 'Newest first'], ['name', 'Name']],
    filter: null,
    note: (d) =>
      `Skills that appeared after ${dateOnly(d.status.baselineAt) || 'the first check'} and passed the security check. Each stays here for 30 days.`,
  },
  trending: {
    label: 'Trending on GitHub',
    title: 'Rising on GitHub',
    noun: 'trending repos',
    items: (d) => d.github.filter(listable),
    sorts: [['rising', 'Fastest rising'], ['stars', 'Most stars'], ['created', 'Newest repos']],
    filter: 'installable',
    note: (d) =>
      `Skill repos ranked by stars gained per day${d.status.githubCheckedAt ? `, checked ${when(d.status.githubCheckedAt)}` : ''}. Each repo's files were security-checked. Install works for repos that publish a plugin marketplace.`,
  },
  marketplace: {
    label: 'Install from Claude',
    title: 'Ready to install',
    noun: 'installable skills',
    items: (d) => d.marketplace.filter(listable),
    sorts: [['popular', 'Most installed'], ['name', 'Name'], ['newest', 'Newest first'], ['safest', 'Fewest warnings']],
    filter: 'category',
    note: (d) =>
      `Everything in your plugin sources (${d.status.marketplaces.map((m) => m.name).join(', ')}) that passed the security check. Install runs claude plugin install, then checks the installed files again.`,
  },
  installed: {
    label: 'Installed',
    title: 'Installed on this computer',
    noun: 'installed plugins and skills',
    items: (d) => [...d.marketplace.filter((x) => x.installed), ...(d.personal || [])],
    sorts: [['name', 'Name'], ['risk', 'Most warnings first']],
    filter: 'type',
    note: installedNote,
  },
  directory: {
    label: 'Full directory',
    title: 'The whole Claude directory',
    noun: 'directory entries',
    items: (d) => d.directory.filter(listable),
    sorts: [['updated', 'Recently updated'], ['reviewed', 'Reviewed first'], ['name', 'Name']],
    filter: 'review',
    note: (d) =>
      `Plugins listed in the Claude app's directory${d.status.directoryFetchedAt ? ` as of ${dateOnly(d.status.directoryFetchedAt)}` : ''}. Skills Hub checks up to ${d.status.directoryBudget} entries a day, reviewed ones first${
        d.hidden.directory && !ui.unchecked ? `; ${whole.format(d.hidden.directory)} are still waiting and hidden` : ''
      }.`,
  },
  blocked: {
    label: 'Blocked',
    title: 'Blocked by the security check',
    noun: 'blocked skills',
    items: (d) => [...d.marketplace, ...(d.personal || []), ...d.github, ...d.directory.filter((x) => !x.installId)].filter((x) => verdictOf(x) === 'blocked'),
    sorts: [['installed', 'Installed first'], ['name', 'Name']],
    filter: null,
    note: () => "These skills contain patterns linked to malicious code, such as running downloaded scripts, stealing credentials or hidden instructions. Skills Hub won't install them. If one is already installed, it's listed first: open its report, then uninstall or remove it.",
  },
  build: {
    label: 'Build a skill',
    title: 'Build a skill',
    noun: 'installable skills',
    builder: true,
    items: () => [],
    sorts: [],
    filter: null,
    note: () => "Describe what you want. Skills Hub writes a SKILL.md that follows Anthropic's current skill guidelines, checks it for security problems, and lets you copy, download or save it.",
  },
  guide: {
    label: 'Install manually',
    title: 'Install skills by hand',
    noun: 'installable skills',
    guide: true,
    items: () => [],
    sorts: [],
    filter: null,
    note: () => 'For the Claude app, a terminal session or your shell. The same guide is in INSTALL-SKILLS-MANUALLY.md in your Claude Skills folder.',
  },
};

function componentCount(c) {
  return c ? c.skills.length + c.commands.length : 0;
}

function installedNote(d) {
  const plugins = d.marketplace.filter((x) => x.installed);
  const personal = d.personal || [];
  const adds = plugins.reduce((n, x) => n + componentCount(x.components), 0);
  return (
    `${plural(plugins.length, 'plugin')} adding ${plural(adds, 'skill or command', 'skills and commands')}, plus ${plural(personal.length, 'personal skill')} in ${d.status.personalDir}. ` +
    'Plugins and skills you install by hand show up here too, checked from their files on disk. Changes load in new Claude sessions.'
  );
}

const FILTERS = {
  category: { heading: 'Category', value: (x) => x.category || 'other', label: cap },
  review: { heading: 'Review', value: (x) => x.review || 'none', label: (v) => REVIEW_LABEL[v] || v },
  installable: { heading: 'Show', value: (x) => (x.installable ? 'yes' : 'no'), label: (v) => (v === 'yes' ? 'One-click install' : 'Open on GitHub') },
  security: { heading: 'Security', value: verdictOf, label: (v) => VERDICT_LABEL[v] || v },
  type: { heading: 'Type', value: (x) => (x.kind === 'personal' ? 'personal' : 'plugin'), label: (v) => (v === 'personal' ? 'Personal skills' : 'Plugins') },
};

const byName = (a, b) => nameOf(a).localeCompare(nameOf(b));
const desc = (f) => (a, b) => (f(b) ?? -Infinity) - (f(a) ?? -Infinity) || byName(a, b);
const time = (iso) => (iso ? Date.parse(iso) : null);
const REVIEW_RANK = { anthropic: 2, partner: 1, none: 0 };
const risk = (x) => (x.security?.counts ? x.security.counts.high * 100 + x.security.counts.medium * 10 + x.security.counts.low : 0);
const SORTS = {
  popular: desc((x) => x.installs),
  name: byName,
  newest: desc((x) => time(x.firstSeen)),
  rising: desc((x) => x.perDay),
  stars: desc((x) => x.stars),
  created: desc((x) => time(x.created)),
  updated: desc((x) => time(x.updated)),
  reviewed: (a, b) => (REVIEW_RANK[b.review] || 0) - (REVIEW_RANK[a.review] || 0) || SORTS.updated(a, b),
  risk: desc(risk),
  safest: (a, b) => risk(a) - risk(b) || SORTS.popular(a, b),
  installed: (a, b) => Number(isInstalled(b)) - Number(isInstalled(a)) || byName(a, b),
};

const hay = new WeakMap();
function haystack(x) {
  if (!hay.has(x)) {
    hay.set(x, [x.title, x.name, x.description, x.repo, x.category, x.marketplace, ...(x.topics || [])].filter(Boolean).join(' ').toLowerCase());
  }
  return hay.get(x);
}

const viewItems = (view) => VIEWS[view].items(ui.data);

function currentItems() {
  const v = VIEWS[ui.view];
  let items = viewItems(ui.view);
  const f = ui.filter[ui.view];
  if (v.filter && f != null) items = items.filter((x) => FILTERS[v.filter].value(x) === f);
  const terms = ui.q.toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length) items = items.filter((x) => terms.every((t) => haystack(x).includes(t)));
  return [...items].sort(SORTS[ui.sort[ui.view] || v.sorts[0]?.[0]]);
}

// ---------------------------------------------------------------- data
function indexData() {
  ui.byId = new Map(ui.data.marketplace.map((x) => [x.id, x]));
}

async function loadCatalog() {
  ui.data = await api(`/api/catalog${ui.unchecked ? '?unchecked=1' : ''}`);
  indexData();
}

function upsert(item) {
  if (!item) return;
  const i = ui.data.marketplace.findIndex((x) => x.id === item.id);
  if (i >= 0) ui.data.marketplace[i] = item;
  else ui.data.marketplace.push(item);
  ui.byId.set(item.id, item);
  for (const d of ui.data.directory) {
    if (d.installId === item.id) {
      d.installed = item.installed;
      d.security = item.security;
    }
  }
}

function findItem(key) {
  return ui.byId.get(key) || ui.data.github.find((x) => x.id === key) || ui.data.directory.find((x) => x.id === key) || (ui.data.personal || []).find((x) => x.id === key) || null;
}

function rowState(key) {
  if (!ui.rows.has(key)) ui.rows.set(key, { busy: false, busyId: null, busyLabel: null, lines: [], choices: null, opened: false, secOpen: false, full: null, compOpen: false, manualOpen: false });
  return ui.rows.get(key);
}

// ---------------------------------------------------------------- render: chrome
function renderStatus() {
  const s = ui.data?.status;
  const el = $('#check-status');
  const btn = $('#check-now');
  el.replaceChildren();
  if (!s) return;
  const busy = s.checking || s.scan?.running;
  btn.disabled = busy;
  btn.textContent = busy ? 'Checking…' : 'Check now';
  if (s.checking && !s.scan?.running) {
    el.append('Looking for new skills in Claude and on GitHub…');
  } else if (s.lastCheck) {
    el.append('Checked ', h('strong', { text: when(s.lastCheck) }), `. Next check ${when(s.nextCheck)}.`);
  } else {
    el.append('Not checked yet.');
  }
  const sec = h('span', { class: 'sec-line' });
  if (s.scan?.running) {
    sec.append(`Security check running: ${whole.format(s.scan.done)} of ${whole.format(s.scan.total)} done. Skills appear once they pass.`);
  } else if (s.security) {
    const v = s.security;
    sec.append(
      `Security: ${whole.format(v.passed)} passed, ${whole.format(v.review)} with warnings, `,
      h('span', { class: v.blocked ? 'is-blocked' : null, text: `${whole.format(v.blocked)} blocked` }),
      v.unchecked ? `, ${whole.format(v.unchecked)} couldn't be checked.` : '.',
    );
  }
  el.append(sec);
  if (s.lastError) el.append(h('span', { class: 'is-error', text: ` Last check had a problem: ${s.lastError}` }));
}

function renderViews() {
  const ul = $('#views');
  ul.replaceChildren(
    ...Object.entries(VIEWS).map(([key, v]) => {
      if (v.guide || v.builder) {
        return h('li', { class: v.builder ? 'views-guide' : null }, h('button', { class: 'view-btn', type: 'button', 'aria-current': ui.view === key ? 'true' : 'false', onclick: () => setView(key) }, h('span', { text: v.label })));
      }
      const n = viewItems(key).length;
      const tone = key === 'new' && n ? ' has-new' : key === 'blocked' && n ? ' has-blocked' : '';
      return h(
        'li',
        null,
        h(
          'button',
          { class: 'view-btn', type: 'button', 'aria-current': ui.view === key ? 'true' : 'false', onclick: () => setView(key) },
          h('span', { text: v.label }),
          h('span', { class: `count${tone}`, text: whole.format(n) }),
        ),
      );
    }),
  );
}

function renderFilters() {
  const box = $('#filters');
  const v = VIEWS[ui.view];
  if (v.guide || v.builder) return box.replaceChildren();
  const parts = [];
  if (v.filter) {
    const F = FILTERS[v.filter];
    const counts = new Map();
    for (const x of viewItems(ui.view)) {
      const k = F.value(x);
      counts.set(k, (counts.get(k) || 0) + 1);
    }
    const active = ui.filter[ui.view] ?? null;
    const option = (value, label, n) =>
      h(
        'li',
        null,
        h(
          'button',
          {
            class: 'filter-btn',
            type: 'button',
            'aria-pressed': String(active === value),
            onclick: () => {
              ui.filter[ui.view] = value;
              ui.shown = PAGE;
              renderFilters();
              renderList();
            },
          },
          h('span', { text: label }),
          h('span', { class: 'count', text: whole.format(n) }),
        ),
      );
    const total = [...counts.values()].reduce((a, b) => a + b, 0);
    parts.push(
      h('h3', { text: F.heading }),
      h('ul', { class: 'filter-list', role: 'list' }, option(null, 'All', total), [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => option(k, F.label(k), n))),
    );
  }
  const hiddenTotal = (ui.data.hidden?.marketplace || 0) + (ui.data.hidden?.directory || 0) + (ui.data.hidden?.github || 0);
  parts.push(
    h(
      'label',
      { class: 'toggle' },
      h('input', {
        type: 'checkbox',
        checked: ui.unchecked,
        onchange: async (e) => {
          ui.unchecked = e.target.checked;
          await loadCatalog();
          render();
        },
      }),
      h('span', null, 'Show skills not checked yet', ui.unchecked ? null : h('span', { class: 'count', text: ` ${whole.format(hiddenTotal)}` })),
    ),
  );
  box.replaceChildren(...parts);
}

function renderHead() {
  const v = VIEWS[ui.view];
  $('#view-title').textContent = v.title;
  $('#view-note').textContent = v.note(ui.data);
  const sel = $('#sort');
  const cur = ui.sort[ui.view] || v.sorts[0]?.[0];
  sel.replaceChildren(...v.sorts.map(([k, label]) => h('option', { value: k, selected: k === cur, text: label })));
  sel.parentElement.hidden = v.sorts.length < 2;
  $('#q').placeholder = v.guide || v.builder ? `Search ${whole.format(VIEWS.marketplace.items(ui.data).length)} installable skills` : `Search ${whole.format(viewItems(ui.view).length)} ${v.noun}`;
}

// ---------------------------------------------------------------- render: security
function securityBadge(x) {
  const s = x.security || { verdict: 'unchecked' };
  const row = rowState(x.id);
  let text;
  const c = s.counts || {};
  if (s.verdict === 'passed') text = c.low ? `✓ Checked, ${plural(c.low, 'note')}` : '✓ Security checked';
  else if (s.verdict === 'review') text = `⚠ ${plural(c.medium, 'warning')}`;
  else if (s.verdict === 'blocked') text = `✕ Blocked: ${plural(c.high, 'serious issue')}`;
  else if (s.verdict === 'error') text = "Couldn't check";
  else text = 'Not checked yet';
  const clickable = s.verdict !== 'unchecked';
  return h(
    clickable ? 'button' : 'span',
    {
      class: `sec sec-${s.verdict}`,
      type: clickable ? 'button' : null,
      'aria-expanded': clickable ? String(row.secOpen) : null,
      title: clickable ? 'Show the security report' : 'Checked before install',
      onclick: clickable
        ? () => {
            row.secOpen = !row.secOpen;
            updateRow(x.id);
          }
        : null,
    },
    text,
  );
}

function findingEl(f) {
  return h(
    'li',
    { class: `finding finding-${f.severity}` },
    h('span', { class: 'sev', text: SEV_LABEL[f.severity] }),
    h(
      'div',
      null,
      h('strong', { text: f.title }),
      f.why ? h('p', { text: f.why }) : null,
      f.file ? h('p', { class: 'where', text: `${f.file}${f.line ? `:${f.line}` : ''}${f.count > 1 ? ` and ${f.count - 1} more place${f.count === 2 ? '' : 's'} in this file` : ''}` }) : null,
      f.excerpt ? h('code', { class: 'excerpt', text: f.excerpt }) : null,
      f.note ? h('p', { class: 'finding-note', text: f.note }) : null,
    ),
  );
}

function securityPanel(x) {
  const row = rowState(x.id);
  if (!row.secOpen) return null;
  const s = row.full || x.security || {};
  const kids = [];
  const st = s.stats;
  const bits = [];
  if (s.scannedAt) bits.push(`Checked ${dateOnly(s.scannedAt)}${s.origin ? ` from its ${s.origin}` : ''}.`);
  if (st?.files != null) bits.push(`${plural(st.files, 'file')} read.`);
  if (st?.hooks?.length) bits.push(`Runs automatically on: ${st.hooks.join(', ')}.`);
  if (st?.mcpServers?.length) bits.push(`MCP servers: ${st.mcpServers.join(', ')}.`);
  if (bits.length) kids.push(h('p', { class: 'sec-summary', text: bits.join(' ') }));
  if (s.error) kids.push(h('p', { class: 'msg-error', text: `Couldn't check it: ${s.error}` }));

  const findings = (s.findings || []).filter((f) => f.severity !== 'info');
  const info = (s.findings || []).filter((f) => f.severity === 'info');
  if (findings.length) kids.push(h('ul', { class: 'findings', role: 'list' }, findings.map(findingEl)));
  else if (s.verdict === 'passed') kids.push(h('p', { class: 'msg-ok', text: 'No risky patterns found.' }));
  if (info.length) kids.push(h('h4', { text: 'What it does' }), h('ul', { class: 'findings findings-info', role: 'list' }, info.map(findingEl)));

  if (!row.full && (s.more || x.security?.verdict !== 'unchecked')) {
    kids.push(
      h(
        'button',
        {
          class: 'btn-link',
          type: 'button',
          onclick: async (e) => {
            e.target.disabled = true;
            try {
              row.full = await api(`/api/scan?key=${encodeURIComponent(secKey(x))}`);
            } catch (err) {
              toast(err.message, true);
            }
            updateRow(x.id);
          },
        },
        s.more ? `Show the full report (${plural(s.more, 'more finding')})` : 'Show the full report',
      ),
    );
  }
  kids.push(h('p', { class: 'sec-caveat', text: "This is an automated check of the skill's files for known risky patterns. It can miss things, so install skills from authors you trust." }));
  return h('div', { class: `sec-panel sec-panel-${s.verdict || 'unchecked'}` }, kids);
}

const secKey = (x) => (x.kind === 'directory' && x.installId ? x.installId : x.id);

// ---------------------------------------------------------------- render: rows
function nameEl(x) {
  const inner = x.kind === 'github' ? [h('span', { class: 'owner', text: `${x.owner}/` }), x.title] : [x.title || x.name];
  return h('h3', { class: 'skill-name' }, x.url ? h('a', { href: x.url, target: '_blank', rel: 'noopener noreferrer' }, inner) : inner);
}

function badges(x) {
  const out = [securityBadge(x)];
  if (x.isNew) out.push(h('span', { class: 'badge badge-new', text: 'New' }));
  if (x.review === 'anthropic') out.push(h('span', { class: 'badge badge-anthropic', text: 'Built by Anthropic' }));
  else if (x.review === 'partner') out.push(h('span', { class: 'badge', text: 'Partner reviewed' }));
  return out;
}

const SCOPE_LABEL = { user: 'For you, in every project', project: 'For everyone in this project', local: 'For you, in this project' };

function toggleBtn(x, flag, label) {
  const row = rowState(x.id);
  return h(
    'button',
    {
      class: 'meta-toggle',
      type: 'button',
      'aria-expanded': String(row[flag]),
      onclick: () => {
        row[flag] = !row[flag];
        updateRow(x.id);
      },
    },
    label,
  );
}

function componentsLabel(c) {
  const parts = [];
  if (c.skills.length) parts.push(plural(c.skills.length, 'skill'));
  if (c.commands.length) parts.push(plural(c.commands.length, 'command'));
  if (c.agents.length) parts.push(plural(c.agents.length, 'agent'));
  return parts.length ? parts.join(', ') : null;
}

function meta(x) {
  const m = [];
  const link = (href, text) => h('a', { href, target: '_blank', rel: 'noopener noreferrer', text });
  const comps = x.components && componentsLabel(x.components);
  if (x.kind === 'personal') {
    m.push(h('span', { text: x.isPlugin ? 'Plugin in your skills folder' : 'Personal skill' }));
    if (!x.isPlugin) m.push(h('span', null, 'Use it with ', h('code', { text: `/${x.title}` })));
    m.push(h('span', { class: 'path', text: x.path + (x.isLink ? ' (linked folder)' : '') }));
    if (comps) m.push(toggleBtn(x, 'compOpen', `Adds ${comps}`));
    m.push(toggleBtn(x, 'manualOpen', 'Manage manually'));
  } else if (x.kind === 'marketplace') {
    if (x.installed && comps) m.push(toggleBtn(x, 'compOpen', `Adds ${comps}`));
    m.push(h('span', { text: cap(x.category) }));
    if (x.installs != null) m.push(h('span', { text: `${compact.format(x.installs)} installs` }));
    if (x.marketplace !== 'claude-plugins-official') m.push(h('span', { text: `From ${x.marketplace}` }));
    if (x.installed && x.version) m.push(h('span', { text: `Version ${x.version}` }));
    if (x.installed && x.scope) m.push(h('span', { text: SCOPE_LABEL[x.scope] || `Managed by your organization` }));
    if (x.url) m.push(link(x.url, 'Source'));
  } else if (x.kind === 'directory') {
    if (x.updated) m.push(h('span', { text: `Updated ${dateOnly(x.updated)}` }));
    if (x.version) m.push(h('span', { text: `Version ${x.version}` }));
    if (x.url) m.push(link(x.url, 'Source'));
  } else {
    m.push(h('span', { text: `${compact.format(x.stars)} stars` }));
    if (x.gain != null) m.push(h('span', { class: 'rise', text: `+${whole.format(x.gain)} since ${dateOnly(x.gainSince)}` }));
    else m.push(h('span', { class: 'rise', text: `About ${x.perDay >= 1000 ? compact.format(x.perDay) : whole.format(Math.max(1, Math.round(x.perDay)))} stars a day` }));
    m.push(h('span', { text: `Updated ${dateOnly(x.pushed)}` }));
    if (x.installable) m.push(h('span', { text: plural(x.plugins.length, 'plugin') }));
    if (x.license) m.push(h('span', { text: x.license }));
  }
  if (x.kind !== 'personal' && verdictOf(x) !== 'blocked') m.push(toggleBtn(x, 'manualOpen', isInstalled(x) ? 'Manage manually' : 'Install manually'));
  return h('div', { class: 'skill-meta' }, m);
}

function actionEl(x) {
  const row = rowState(x.id);
  const v = verdictOf(x);
  if (row.busy) return h('button', { class: 'btn btn-busy', type: 'button', disabled: true }, row.busyLabel || 'Installing…');

  if (x.kind === 'personal') {
    if (row.busy) return h('button', { class: 'btn btn-busy', type: 'button', disabled: true }, row.busyLabel);
    return h('button', { class: `btn ${v === 'blocked' ? 'btn-danger' : 'btn-quiet'}`, type: 'button', onclick: () => removePersonal(x) }, 'Remove');
  }
  const inSources = x.kind === 'marketplace' || (x.kind === 'directory' && x.installId);
  if (inSources && isInstalled(x)) {
    const id = x.kind === 'marketplace' ? x.id : x.installId;
    const item = ui.byId.get(id);
    const kids = [];
    if (ui.view !== 'installed') kids.push(h('span', { class: 'installed-mark', text: '✓ Installed' }));
    if (item && item.enabled === false) kids.push(h('span', { class: 'off-mark', text: 'Turned off' }));
    if (item?.scope && !SCOPE_LABEL[item.scope]) kids.push(h('span', { class: 'off-mark', text: 'Managed by your organization' }));
    else kids.push(h('button', { class: `btn ${v === 'blocked' ? 'btn-danger' : 'btn-quiet'}`, type: 'button', onclick: () => uninstallById(id, x.id) }, 'Uninstall'));
    return kids;
  }
  if (v === 'blocked') return h('button', { class: 'btn btn-blocked', type: 'button', disabled: true, title: "Skills Hub won't install skills that fail the security check" }, 'Blocked');
  if (v === 'error') return x.url ? h('a', { class: 'btn btn-quiet', href: x.url, target: '_blank', rel: 'noopener noreferrer' }, 'Open source') : null;

  const label = v === 'unchecked' ? 'Check and install' : 'Install';
  if (inSources) {
    const id = x.kind === 'marketplace' ? x.id : x.installId;
    return h('button', { class: 'btn btn-install', type: 'button', onclick: () => startInstall(id, x.id) }, label);
  }
  if ((x.kind === 'directory' && x.repo) || (x.kind === 'github' && x.installable)) {
    return h('button', { class: 'btn btn-install', type: 'button', onclick: () => installFromRepo(x) }, label);
  }
  if (x.url) return h('a', { class: 'btn btn-quiet', href: x.url, target: '_blank', rel: 'noopener noreferrer' }, 'Open on GitHub');
  return null;
}

function logEl(x) {
  const row = ui.rows.get(x.id);
  if (!row || (!row.lines.length && !row.choices)) return null;
  const pre = h('pre', null, row.lines.map((l) => h('span', { class: l.cls || null, text: l.text + '\n' })));
  let choices = null;
  if (row.choices) {
    choices = h(
      'ul',
      { class: 'choices', role: 'list' },
      row.choices.map((id) => {
        const p = ui.byId.get(id);
        if (!p) return null;
        const busy = row.busy && row.busyId === id;
        const pv = verdictOf(p);
        const btn = p.installed
          ? h('span', { class: 'installed-mark', text: '✓ Installed' })
          : pv === 'blocked'
            ? h('button', { class: 'btn btn-blocked', type: 'button', disabled: true }, 'Blocked')
            : h('button', { class: `btn ${busy ? 'btn-busy' : 'btn-install'}`, type: 'button', disabled: row.busy, onclick: () => startInstall(id, x.id, row.ackedFindings) }, busy ? 'Installing…' : 'Install');
        return h(
          'li',
          null,
          h('div', null, h('span', { class: 'choice-name', text: p.title }), securityBadgeInline(p), p.description ? h('span', { class: 'choice-desc', text: p.description }) : null),
          btn,
        );
      }),
    );
  }
  const el = h('div', { class: `log${row.opened ? ' is-open' : ''}` }, h('div', null, pre, choices));
  if (!row.opened) {
    row.opened = true;
    requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add('is-open')));
  }
  queueMicrotask(() => (pre.scrollTop = pre.scrollHeight));
  return el;
}

function securityBadgeInline(p) {
  const v = verdictOf(p);
  const c = p.security?.counts || {};
  const text = v === 'passed' ? '✓ Checked' : v === 'review' ? `⚠ ${plural(c.medium, 'warning')}` : v === 'blocked' ? '✕ Blocked' : 'Not checked yet';
  return h('span', { class: `sec sec-${v} sec-inline`, text });
}

function rowEl(x) {
  return h(
    'li',
    { class: `skill skill-${verdictOf(x)}`, 'data-key': x.id },
    h('div', { class: 'skill-head' }, nameEl(x), badges(x)),
    x.description ? h('p', { class: 'skill-desc', text: x.description }) : null,
    meta(x),
    h('div', { class: 'skill-action' }, actionEl(x)),
    componentsPanel(x),
    securityPanel(x),
    manualPanel(x),
    logEl(x),
  );
}

// ---------------------------------------------------------------- render: what an installed plugin adds
function componentsPanel(x) {
  const row = rowState(x.id);
  const c = x.components;
  if (!row.compOpen || !c) return null;
  const ns = x.kind === 'personal' ? x.title : x.name;
  const group = (label, list, invoke) =>
    list.length
      ? [
          h('h4', { text: label }),
          h(
            'ul',
            { class: 'comp-list', role: 'list' },
            list.map((it) => h('li', null, h('code', { text: invoke ? `/${ns}:${it.name}` : it.name }), it.description ? h('span', { text: it.description }) : null)),
          ),
        ]
      : null;
  return h(
    'div',
    { class: 'comp-panel' },
    group('Skills', c.skills, true),
    group('Commands', c.commands, true),
    group('Agents', c.agents, false),
    h('p', { class: 'sec-caveat', text: 'Type / in Claude to use a skill or command. Claude also uses skills on its own when your request matches them.' }),
  );
}

// ---------------------------------------------------------------- render: doing it by hand
// Manual steps follow the system picked in the switch: by default the one this browser runs on.
const MAC = {
  label: 'macOS',
  shell: 'Terminal',
  open: 'Type these commands in Terminal: press ⌘ Space, type Terminal, and press Return.',
  sep: '/',
  skillsDir: '~/.claude/skills',
  skill: (n) => `~/.claude/skills/${n}`,
  projectSkills: '<project>/.claude/skills',
  userSettings: '~/.claude/settings.json',
  projectFile: (f) => `.claude/${f}`,
  cdExample: 'cd ~/src/my-app',
  folderArg: (n) => `~/.claude/skills/${n}`,
  downloadsExample: '~/Downloads/my-skill',
  git: "Needs Git. If it isn't installed, macOS offers to install it the first time you run git.",
  clone: (repo, n) => `git clone --depth 1 https://github.com/${repo}.git /tmp/${n}`,
  find: (n) => `find /tmp/${n} -name SKILL.md`,
  copy: (n, sub) => `mkdir -p ~/.claude/skills && cp -R "/tmp/${n}/${sub}" ~/.claude/skills/`,
  list: 'ls ~/.claude/skills',
  remove: (f) => `mv ~/.claude/skills/${f} ~/.Trash/`,
  removeNote: 'This moves it to the Trash, so you can put it back.',
  restore: (f) => `mv ~/.Trash/${f} ~/.claude/skills/`,
  hub: './start.sh',
  hubNote: 'It keeps running in the background. Stop it with ./start.sh --stop. To start it every time you log in instead:',
  hubAuto: './install-autostart.sh',
};
const SYSTEMS = {
  mac: MAC,
  windows: {
    label: 'Windows',
    shell: 'PowerShell',
    open: 'Type these commands in PowerShell, not Command Prompt: press Start, type PowerShell, and press Enter.',
    sep: '\\',
    skillsDir: '$HOME\\.claude\\skills',
    skill: (n) => `$HOME\\.claude\\skills\\${n}`,
    projectSkills: '<project>\\.claude\\skills',
    userSettings: '$HOME\\.claude\\settings.json',
    projectFile: (f) => `.claude\\${f}`,
    cdExample: 'cd $HOME\\src\\my-app',
    folderArg: (n) => `"$HOME\\.claude\\skills\\${n}"`,
    downloadsExample: '"$HOME\\Downloads\\my-skill"',
    git: "Needs Git for Windows (git-scm.com/download/win). Without it, open the repository on GitHub, choose Code, then Download ZIP, unzip it, and copy the folder that holds SKILL.md.",
    clone: (repo, n) => `git clone --depth 1 https://github.com/${repo}.git "$env:TEMP\\${n}"`,
    find: (n) => `Get-ChildItem "$env:TEMP\\${n}" -Recurse -Filter SKILL.md | ForEach-Object FullName`,
    copy: (n, sub) => `New-Item -ItemType Directory -Force "$HOME\\.claude\\skills" | Out-Null; Copy-Item -Recurse "$env:TEMP\\${n}\\${sub.replace(/\//g, '\\')}" "$HOME\\.claude\\skills\\"`,
    list: 'Get-ChildItem "$HOME\\.claude\\skills"',
    remove: (f) => `Move-Item "$HOME\\.claude\\skills\\${f}" "$env:TEMP\\"`,
    removeNote: 'This moves it to your temp folder, so you can move it back.',
    restore: (f) => `Move-Item "$env:TEMP\\${f}" "$HOME\\.claude\\skills\\"`,
    hub: '.\\start.bat',
    hubNote: 'Or double-click start.bat in File Explorer. It runs in a minimized window; close that window to stop it.',
    hubAuto: null,
  },
  linux: {
    ...MAC,
    label: 'Linux',
    open: 'Type these commands in a terminal.',
    git: 'Needs Git. Install it with your package manager, for example: sudo apt install git',
    remove: (f) => `mv ~/.claude/skills/${f} /tmp/`,
    removeNote: 'This moves it to /tmp, so you can move it back. /tmp is emptied when the computer restarts.',
    restore: (f) => `mv /tmp/${f} ~/.claude/skills/`,
    hubNote: 'It keeps running in the background. Stop it with ./start.sh --stop.',
    hubAuto: null,
  },
};
const PLATFORM_SYSTEM = { darwin: 'mac', win32: 'windows', linux: 'linux' };
const SYSTEM_KEY = 'skills-hub-system';

function detectSystem() {
  const hint = `${navigator.userAgentData?.platform || ''} ${navigator.platform || ''} ${navigator.userAgent || ''}`.toLowerCase();
  if (/\bwin/.test(hint)) return 'windows';
  if (/mac|iphone|ipad/.test(hint)) return 'mac';
  if (/linux|x11|cros/.test(hint)) return 'linux';
  return PLATFORM_SYSTEM[ui.data?.status?.platform] || 'mac';
}

function initSystem() {
  ui.osDetected = detectSystem();
  let saved = null;
  try {
    saved = localStorage.getItem(SYSTEM_KEY);
  } catch {
    /* storage unavailable */
  }
  ui.os = SYSTEMS[saved] ? saved : ui.osDetected;
}

const sys = () => SYSTEMS[ui.os] || MAC;
/** Skills Hub itself runs on this system, so commands can use its real folder. */
const onThisComputer = () => PLATFORM_SYSTEM[ui.data.status.platform] === ui.os;

function checkCmd(arg = '') {
  const s = sys();
  const script = onThisComputer() ? `node "${ui.data.status.hubDir}${s.sep}check-skill.mjs"` : `node skills-hub${s.sep}check-skill.mjs`;
  return arg ? `${script} ${arg}` : script;
}

function setSystem(os, ctx) {
  if (!SYSTEMS[os] || os === ui.os) return;
  ui.os = os;
  try {
    localStorage.setItem(SYSTEM_KEY, os);
  } catch {
    /* storage unavailable */
  }
  render();
  if (typeof B !== 'undefined' && B.result && typeof renderResult === 'function') renderResult();
  document.querySelector(`.os-switch[data-ctx="${CSS.escape(ctx)}"] input[value="${os}"]`)?.focus();
}

let switchCount = 0;
/** "Steps for: macOS | Windows | Linux" — real radio buttons, so arrow keys work. */
function systemSwitch(ctx) {
  const name = `os-${++switchCount}`;
  return h(
    'fieldset',
    { class: 'os-switch', 'data-ctx': ctx },
    h('legend', { class: 'os-label', text: 'Steps for' }),
    Object.entries(SYSTEMS).map(([key, s]) =>
      h(
        'label',
        { class: 'os-opt' },
        h('input', { type: 'radio', name, value: key, checked: ui.os === key, onchange: () => setSystem(key, ctx) }),
        h('span', { text: s.label }),
      ),
    ),
    ui.os !== ui.osDetected ? h('span', { class: 'os-note', text: `This computer looks like ${SYSTEMS[ui.osDetected].label}.` }) : null,
  );
}

async function copyText(text, btn) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = h('textarea', { class: 'visually-hidden', readonly: true });
    ta.value = text;
    document.body.append(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
  btn.textContent = 'Copied';
  setTimeout(() => (btn.textContent = 'Copy'), 1500);
}

function cmdBlock(text) {
  const btn = h('button', { class: 'copy-btn', type: 'button', 'aria-label': `Copy: ${text}` }, 'Copy');
  btn.addEventListener('click', () => copyText(text, btn));
  return h('div', { class: 'cmd-row' }, h('pre', { class: 'cmd-text' }, h('code', { text })), btn);
}

function cloneSteps(repo, name) {
  const s = sys();
  return [
    { text: `Download the repository. ${s.git}`, cmd: s.clone(repo, name) },
    { text: 'Find its skill folders (each holds a SKILL.md):', cmd: s.find(name) },
    { text: 'Copy the ones you want into your skills folder, replacing <skill-folder> with one of the folders found:', cmd: s.copy(name, '<skill-folder>') },
  ];
}

function manualSteps(x) {
  const v = verdictOf(x);
  const steps = [];
  let osSpecific = v === 'unchecked';
  const id = x.kind === 'marketplace' ? x.id : x.kind === 'directory' ? x.installId : null;
  const s = sys();
  if (x.kind === 'personal') {
    steps.push({ text: 'Check its files again:', cmd: checkCmd(s.folderArg(x.folder)) });
    steps.push({ text: `Turn it off or remove it by moving the folder out of your skills folder. ${s.removeNote} (Remove above does this too and keeps a copy you can restore.)`, cmd: s.remove(x.folder) });
    steps.push({ text: 'To turn it back on, move it back:', cmd: s.restore(x.folder) });
    return { title: 'Manage it by hand', steps, osSpecific: true };
  }
  if (id && isInstalled(x)) {
    const it = ui.byId.get(id);
    const scope = it?.scope && it.scope !== 'user' ? ` --scope ${it.scope}` : '';
    steps.push({ text: 'Turn it off for now:', cmd: `claude plugin disable ${id}` });
    steps.push({ text: 'Turn it back on:', cmd: `claude plugin enable ${id}` });
    steps.push({ text: 'Update it:', cmd: `claude plugin update ${id}` });
    steps.push({ text: 'Uninstall it:', cmd: `claude plugin uninstall ${id}${scope}` });
    steps.push({ text: 'Changes load in new Claude sessions, or after /reload-plugins in an open one.' });
    return { title: 'Manage it by hand', steps, alternatives: true };
  }
  if (v === 'review') steps.push({ text: `Read its ${plural(x.security.counts.medium, 'warning')} first: click the ⚠ badge above.`, warn: true });
  if (id) {
    if (v === 'unchecked') steps.push({ text: 'Check it first:', cmd: checkCmd(id) });
    steps.push({ text: `In the Claude app: click + next to the prompt box, choose Add plugins, and pick ${x.title || x.name}. Or, from your shell:`, cmd: `claude plugin install ${id}` });
    steps.push({ text: `For one project only, go to that project's folder first (for example: ${s.cdExample}) and add --scope project (everyone in the repo) or --scope local (just you).` });
    steps.push({ text: 'Start a new Claude session, or run /reload-plugins in an open one.' });
  } else if (x.kind === 'directory' && x.repo) {
    if (v === 'unchecked') steps.push({ text: 'Check it first:', cmd: checkCmd(`${x.repo}${x.sub ? '/' + x.sub : ''}`) });
    steps.push({ text: 'Add its repository as a plugin source:', cmd: `claude plugin marketplace add ${x.repo}` });
    steps.push({ text: 'Install it, using the source name the first command printed:', cmd: `claude plugin install ${x.name}@<source-name>` });
    steps.push({ text: "If adding the source fails, the repository has no plugin catalog. Copy its skill folders instead (see Install manually)." });
  } else if (x.kind === 'github') {
    if (v === 'unchecked') steps.push({ text: 'Check it first:', cmd: checkCmd(x.repo) });
    if (x.installable) {
      steps.push({ text: 'Add the repository as a plugin source:', cmd: `claude plugin marketplace add ${x.repo}` });
      const shown = x.plugins.slice(0, 5);
      steps.push({
        text: x.plugins.length > 1 ? `Install the plugins you want${x.plugins.length > shown.length ? ` (${x.plugins.length} in total; claude plugin marketplace list shows them)` : ''}:` : 'Install it:',
        cmds: shown.map((p) => `claude plugin install ${p.name}@${x.marketplaceName}`),
      });
      steps.push({ text: 'Start a new Claude session, or run /reload-plugins in an open one.' });
    } else {
      steps.push(...cloneSteps(x.repo, x.title));
      osSpecific = true;
      steps.push({ text: "Claude picks up new skill folders right away; run /reload-skills if one doesn't appear. If the repository's README has its own install steps, follow those." });
    }
  }
  return { title: 'Install it by hand', steps, osSpecific };
}

function manualPanel(x) {
  const row = rowState(x.id);
  if (!row.manualOpen) return null;
  const { title, steps, alternatives, osSpecific } = manualSteps(x);
  const items = steps.map((s) =>
    h('li', { class: s.warn ? 'step-warn' : null }, h('p', { text: s.text }), s.cmd ? cmdBlock(s.cmd) : null, (s.cmds || []).map(cmdBlock)),
  );
  return h(
    'div',
    { class: 'manual-panel' },
    h('h4', { text: title }),
    osSpecific ? [systemSwitch(`row:${x.id}`), h('p', { class: 'os-open', text: sys().open })] : null,
    h(alternatives ? 'ul' : 'ol', { class: 'manual-steps', role: 'list' }, items),
    h('button', { class: 'btn-link', type: 'button', onclick: () => setView('guide') }, 'Full guide to installing by hand'),
  );
}

function updateRow(key) {
  const li = document.querySelector(`li[data-key="${CSS.escape(key)}"]`);
  if (!li) return;
  const hadFocus = li.contains(document.activeElement);
  const focusedSec = document.activeElement?.classList?.contains('sec');
  const x = findItem(key);
  if (!x) return;
  const fresh = rowEl(x);
  li.replaceWith(fresh);
  if (hadFocus) {
    const target = focusedSec ? fresh.querySelector('button.sec') : fresh.querySelector('.skill-action button:not(:disabled), .skill-action a, .choices button:not(:disabled)');
    (target || fresh.querySelector('h3 a'))?.focus();
  }
}

function renderList() {
  const items = currentItems();
  const list = $('#list');
  const empty = $('#empty');
  list.replaceChildren(...items.slice(0, ui.shown).map(rowEl));
  const left = items.length - ui.shown;
  const more = $('#more');
  more.hidden = left <= 0;
  more.textContent = `Show ${Math.min(PAGE, left)} more of ${whole.format(left)}`;

  renderRemoved();
  empty.hidden = items.length > 0;
  if (!items.length) {
    const kids = [];
    const scanning = ui.data.status.scan?.running;
    if (ui.q) {
      kids.push(h('strong', { text: `No ${VIEWS[ui.view].noun} match “${ui.q}”` }));
      kids.push(h('p', { text: 'Try fewer words, clear the filter, or search the full directory.' }));
      if (ui.view !== 'directory') kids.push(h('button', { class: 'btn btn-quiet', type: 'button', onclick: () => setView('directory') }, 'Search the full directory'));
    } else if (scanning && ui.view !== 'blocked') {
      kids.push(h('strong', { text: 'Checking skills for security issues' }));
      kids.push(h('p', { text: 'Skills show up here as soon as they pass. This first check takes a few minutes.' }));
    } else if (ui.view === 'new') {
      kids.push(h('strong', { text: 'Nothing new yet' }));
      kids.push(h('p', { text: `Skills Hub started tracking ${dateOnly(ui.data.status.baselineAt) || 'today'} and checks once a day. New skills that pass the security check land here, and you get a notification.` }));
    } else if (ui.view === 'blocked') {
      kids.push(h('strong', { text: 'Nothing blocked' }));
      kids.push(h('p', { text: 'No checked skill contains a serious issue.' }));
    } else if (ui.view === 'trending') {
      kids.push(h('strong', { text: "GitHub hasn't been checked yet" }));
      kids.push(h('p', { text: 'Run a check to pull the skill repos climbing fastest on GitHub.' }));
      kids.push(h('button', { class: 'btn btn-quiet', type: 'button', onclick: checkNow }, 'Check now'));
    } else if (ui.view === 'installed') {
      kids.push(h('strong', { text: 'No skills installed yet' }));
      kids.push(h('p', { text: 'Pick some from Install from Claude.' }));
    } else {
      kids.push(h('strong', { text: 'Nothing here' }));
    }
    empty.replaceChildren(...kids);
  }
}

function renderRemoved() {
  const box = $('#extra');
  const removed = ui.data.removed || [];
  box.hidden = ui.view !== 'installed' || !removed.length;
  if (box.hidden) return box.replaceChildren();
  box.replaceChildren(
    h('h3', { text: 'Recently removed' }),
    h('p', { class: 'view-note', text: 'Skill folders you removed here. Skills Hub keeps a copy so you can put them back.' }),
    h(
      'ul',
      { class: 'removed-list', role: 'list' },
      removed.map((r) =>
        h(
          'li',
          null,
          h('span', null, h('strong', { text: r.name }), h('span', { class: 'removed-when', text: ` removed ${when(r.removedAt)}` })),
          h('button', { class: 'btn btn-quiet', type: 'button', onclick: (e) => restorePersonal(r, e.currentTarget) }, 'Restore'),
        ),
      ),
    ),
  );
}

function render() {
  renderStatus();
  renderViews();
  renderFilters();
  renderHead();
  const page = VIEWS[ui.view].guide ? 'guide' : VIEWS[ui.view].builder ? 'builder' : null;
  $('#guide').hidden = page !== 'guide';
  $('#builder').hidden = page !== 'builder';
  for (const sel of ['#list', '#empty', '#more', '#extra']) if (page) $(sel).hidden = true;
  $('#list').hidden = Boolean(page);
  if (page === 'guide') renderGuide();
  else if (page === 'builder') window.openBuilder?.();
  else renderList();
}

// The "Install manually" guide, written for the selected system.
function renderGuide() {
  const s = sys();
  const code = (t) => h('code', { text: t });
  const steps = (items) => h('ol', { class: 'manual-steps' }, items.map(([text, cmd]) => h('li', null, h('p', { text }), cmdBlock(cmd))));
  const table = (head, rows) =>
    h('table', null, h('thead', null, h('tr', null, head.map((t) => h('th', { scope: 'col', text: t })))), h('tbody', null, rows.map((r) => h('tr', null, r.map((c) => h('td', null, c))))));

  $('#guide').replaceChildren(
    systemSwitch('guide'),
    h('p', { class: 'os-open', text: s.open }),
    h('p', null, 'Skills Hub installs with one click and checks each skill first. You can also do it yourself. There are two kinds of thing to install:'),
    h(
      'ul',
      null,
      h('li', null, h('strong', { text: 'Plugins' }), ' bundle one or more skills, and sometimes agents, hooks or MCP servers. They come from a plugin source and have names like ', code('commit-commands@claude-plugins-official'), '.'),
      h('li', null, h('strong', { text: 'Skill folders' }), ' are a single folder holding a ', code('SKILL.md'), ' file. You copy them into place.'),
    ),

    h('h3', { text: 'Check it before you install it' }),
    h('p', { text: 'Skills Hub checks everything it lists. For anything else, run the same check yourself. It reads the files and runs nothing.' }),
    cmdBlock(checkCmd('commit-commands@claude-plugins-official')),
    h('p', { text: 'It also takes a GitHub repository, a folder inside one, or a folder on your computer:' }),
    cmdBlock(checkCmd('anthropics/skills/skills/pdf')),
    cmdBlock(checkCmd(s.downloadsExample)),
    onThisComputer() ? null : h('p', { class: 'b-hint', text: `Run these from the folder that contains skills-hub on the ${s.label} computer.` }),
    h('p', null, h('strong', { text: 'Passed' }), ' means fine to install, ', h('strong', { text: 'warnings' }), ' means read them first, and ', h('strong', { text: 'blocked' }), " means don't install it."),

    h('h3', { text: 'Install a plugin from a source you already have' }),
    h('p', { text: 'Every skill under Install from Claude is in your sources. Use any one of these:' }),
    h(
      'ul',
      null,
      h('li', null, h('strong', { text: 'In the Claude app:' }), ' click ', h('strong', { text: '+' }), ' next to the prompt box, choose ', h('strong', { text: 'Add plugins' }), ', pick the plugin, then choose who gets it.'),
      h('li', null, h('strong', { text: 'In a Claude Code session' }), ` (run ${'claude'} in ${s.shell}): type `, code('/plugin install commit-commands@claude-plugins-official'), ', or ', code('/plugin'), ' to browse.'),
      h('li', null, h('strong', { text: `From ${s.shell}:` })),
    ),
    cmdBlock('claude plugin install commit-commands@claude-plugins-official'),
    h('p', null, 'Start a new Claude session, or run ', code('/reload-plugins'), ' in an open one. Type ', code('/'), ' to find its skills, named like ', code('/commit-commands:commit'), '.'),
    table(
      ['Who gets it', 'Add to the command', 'Recorded in'],
      [
        ['You, in every project', 'nothing (the default)', code(s.userSettings)],
        ['Everyone working in a project', code('--scope project'), [code(s.projectFile('settings.json')), ', which you commit']],
        ['You, in one project', code('--scope local'), code(s.projectFile('settings.local.json'))],
      ],
    ),
    h('p', null, 'For project and local installs, go to the project folder first, for example ', code(s.cdExample), '.'),

    h('h3', { text: 'Install a plugin from a GitHub repository' }),
    steps([
      ['Add the repository as a plugin source:', 'claude plugin marketplace add owner/repo'],
      ['Find the name it registered under:', 'claude plugin marketplace list'],
      ['Install the plugin:', 'claude plugin install plugin-name@source-name'],
    ]),
    h('p', null, 'Pin a version with ', code('owner/repo#v1.2.0'), '. If adding the source fails, the repository has no plugin catalog, so copy its skill folders instead.'),

    h('h3', { text: 'Install a single skill folder' }),
    h('p', null, 'Copy the folder that holds ', code('SKILL.md'), ' into ', code(s.skillsDir), ' for all your projects, or into ', code(s.projectSkills), ' for one project (commit it to share it). Copying one out of a GitHub repository:'),
    h('p', { class: 'b-hint', text: s.git }),
    steps([
      ['Download the repository:', s.clone('owner/repo', 'repo')],
      ['Find its skill folders:', s.find('repo')],
      ['Copy the one you want:', s.copy('repo', 'path/to/skill-folder')],
    ]),
    h('p', null, 'Claude picks up new skill folders in open sessions; run ', code('/reload-skills'), " if one doesn't appear. Use it with ", code('/folder-name'), ', or let Claude use it when your request matches.'),

    h('h3', { text: "See what's installed" }),
    h('p', { text: 'The Installed view lists every plugin with the skills it adds, plus your skill folders. Plugins and skills you install by hand show up there too. Or list them yourself:' }),
    cmdBlock('claude plugin list'),
    cmdBlock(s.list),

    h('h3', { text: 'Turn off, update or remove' }),
    table(
      ['To', 'Plugin', 'Skill folder'],
      [
        ['Turn off for now', code('claude plugin disable name@source'), code(s.remove('name'))],
        ['Turn back on', code('claude plugin enable name@source'), code(s.restore('name'))],
        ['Update', code('claude plugin update name@source'), 'Copy the new version over it'],
        ['Remove', code('claude plugin uninstall name@source'), 'Remove in the Installed view, which keeps a copy you can restore'],
      ],
    ),
    h('p', { class: 'b-hint', text: s.removeNote }),

    h('h3', { text: 'Run Skills Hub' }),
    h('p', { text: `In ${s.shell}, from the skills-hub folder:` }),
    cmdBlock(s.hub),
    h('p', { class: 'b-hint', text: s.hubNote }),
    s.hubAuto ? cmdBlock(s.hubAuto) : null,
    h('p', null, 'Every skill also has its own ', h('strong', { text: 'Install manually' }), ' or ', h('strong', { text: 'Manage manually' }), ' link with the exact commands for this system.'),
  );
}

function setView(key) {
  if (!VIEWS[key]) return;
  ui.view = key;
  ui.shown = PAGE;
  history.replaceState(null, '', `#${key}`);
  render();
}

// ---------------------------------------------------------------- dialogs
let toastTimer;
function toast(text, isError = false) {
  const t = $('#toast');
  t.textContent = text;
  t.classList.toggle('is-error', isError);
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), isError ? 9000 : 6000);
}

function confirmDialog({ title, body, findings = [], cmd = null, ok, danger = false }) {
  const dlg = $('#confirm');
  $('#confirm-title').textContent = title;
  $('#confirm-body').textContent = body;
  const list = $('#confirm-findings');
  const shown = findings.filter((f) => f.severity === 'medium' || f.severity === 'high');
  list.replaceChildren(...shown.map(findingEl));
  list.hidden = !shown.length;
  $('#confirm-cmd').textContent = cmd || '';
  $('#confirm-cmd').hidden = !cmd;
  const okBtn = $('#confirm-ok');
  okBtn.textContent = ok;
  okBtn.className = `btn ${danger ? 'btn-danger' : 'btn-install'}`;
  dlg.returnValue = '';
  dlg.showModal();
  return new Promise((resolve) => dlg.addEventListener('close', () => resolve(dlg.returnValue === 'ok'), { once: true }));
}

async function fullSecurity(key, fallback) {
  try {
    return await api(`/api/scan?key=${encodeURIComponent(key)}`);
  } catch {
    return fallback;
  }
}

function reviewDialog(name, sec, extra = {}) {
  const n = sec.counts?.medium || 0;
  return confirmDialog({
    title: `${name} has ${plural(n, 'security warning')}`,
    body:
      (extra.lead || '') +
      "Skills Hub found these in its files. They aren't necessarily harmful, but read them before you install.",
    findings: sec.findings || [],
    cmd: extra.cmd || null,
    ok: extra.ok || 'Install anyway',
  });
}

// Warnings you already accepted for a source don't need accepting again for its plugins.
function coveredBy(sec, accepted) {
  if (!accepted || !sec?.findings) return false;
  return sec.findings.filter((f) => f.severity === 'medium').every((f) => accepted.has(`${f.rule}|${(f.file || '').split('/').slice(-2).join('/')}`) || accepted.has(`${f.rule}|*`));
}
function acceptedSet(sec) {
  const s = new Set();
  for (const f of sec?.findings || []) {
    if (f.severity !== 'medium') continue;
    s.add(`${f.rule}|${(f.file || '').split('/').slice(-2).join('/')}`);
  }
  return s;
}

// ---------------------------------------------------------------- actions
async function startInstall(id, key, accepted = null) {
  const item = ui.byId.get(id);
  let ack = null;
  if (item && verdictOf(item) === 'review') {
    const sec = await fullSecurity(id, item.security);
    if (coveredBy(sec, accepted)) ack = sec.fingerprint;
    else {
      if (!(await reviewDialog(item.title, sec))) return;
      ack = sec.fingerprint;
    }
  }
  return installById(id, key, ack);
}

async function installById(id, key, ack = null) {
  const row = rowState(key);
  if (row.busy) return;
  const item = ui.byId.get(id);
  const name = item?.title || id;
  row.busy = true;
  row.busyId = id;
  row.busyLabel = 'Checking…';
  row.lines.push({ text: `Checking ${name} for security issues…` });
  updateRow(key);
  let retryAck = null;
  try {
    const r = await api('/api/install', { id, ack });
    if (r.item) upsert(r.item);
    if (r.needsAck) {
      row.lines.push({ text: r.message, cls: 'msg-warn' });
      row.busy = false;
      updateRow(key);
      if (await reviewDialog(name, r.security)) retryAck = r.security.fingerprint;
      else row.lines.push({ text: 'Install cancelled.' });
      return;
    }
    if (r.blocked || (!r.ok && r.security && !r.output)) {
      row.lines.push({ text: r.message, cls: 'msg-error' });
      row.secOpen = true;
      toast(r.message, true);
      return;
    }
    row.lines.push({ text: `$ claude plugin install ${id} --scope user`, cls: 'cmd-line' });
    if (r.output) row.lines.push({ text: r.output });
    if (r.ok) {
      const v = r.security?.verdict;
      row.lines.push({ text: `Checked the installed files again: ${v === 'passed' ? 'no risky patterns found' : v === 'review' ? 'same warnings as before' : v}.`, cls: 'msg-ok' });
      row.lines.push({ text: `Installed ${name}. Start a new Claude session to use it.`, cls: 'msg-ok' });
      toast(`Installed ${name}. Start a new Claude session to use it.`);
    } else {
      row.lines.push({ text: r.message || 'Install failed.', cls: 'msg-error' });
      if (r.removed != null) row.secOpen = true;
      toast(r.message || 'Install failed.', true);
    }
  } catch (e) {
    row.lines.push({ text: e.message, cls: 'msg-error' });
    toast(e.message, true);
  } finally {
    row.busy = false;
    row.busyId = null;
    updateRow(key);
    renderViews();
  }
  if (retryAck) return installById(id, key, retryAck);
}

async function uninstallById(id, key) {
  const item = ui.byId.get(id);
  const name = item?.title || id;
  const ok = await confirmDialog({
    title: `Uninstall ${name}?`,
    body: 'It stops loading in new Claude sessions. You can install it again later.',
    cmd: `claude plugin uninstall ${id}`,
    ok: 'Uninstall',
    danger: true,
  });
  if (!ok) return;
  const row = rowState(key);
  row.busy = true;
  row.busyLabel = 'Uninstalling…';
  row.lines.push({ text: `$ claude plugin uninstall ${id}`, cls: 'cmd-line' });
  updateRow(key);
  try {
    const r = await api('/api/uninstall', { id });
    if (r.output) row.lines.push({ text: r.output });
    if (r.item) upsert(r.item);
    if (r.ok) {
      row.lines.push({ text: `Uninstalled ${name}.`, cls: 'msg-ok' });
      toast(`Uninstalled ${name}.`);
    } else {
      row.lines.push({ text: r.message || 'Uninstall failed.', cls: 'msg-error' });
      toast(r.message || 'Uninstall failed.', true);
    }
  } catch (e) {
    row.lines.push({ text: e.message, cls: 'msg-error' });
    toast(e.message, true);
  } finally {
    row.busy = false;
    if (ui.view === 'installed') {
      renderHead();
      renderFilters();
      renderList();
    } else updateRow(key);
    renderViews();
  }
}

async function removePersonal(x) {
  const ok = await confirmDialog({
    title: `Remove ${x.title}?`,
    body: `Skills Hub moves its folder out of ${ui.data.status.personalDir} and keeps a copy, so you can restore it from Recently removed. Claude stops offering it once it notices the change.`,
    ok: 'Remove',
    danger: true,
  });
  if (!ok) return;
  const row = rowState(x.id);
  row.busy = true;
  row.busyLabel = 'Removing…';
  updateRow(x.id);
  try {
    const r = await api('/api/remove-skill', { folder: x.folder });
    await loadCatalog();
    toast(r.message);
  } catch (e) {
    toast(e.message, true);
  } finally {
    row.busy = false;
    render();
  }
}

async function restorePersonal(r, btn) {
  btn.disabled = true;
  btn.textContent = 'Restoring…';
  try {
    const res = await api('/api/restore-skill', { id: r.id });
    await loadCatalog();
    toast(res.message);
  } catch (e) {
    toast(e.message, true);
  }
  render();
}

async function installFromRepo(x) {
  const single = x.kind === 'directory';
  const trust =
    x.review === 'anthropic'
      ? 'This plugin is built by Anthropic.'
      : x.review === 'partner'
        ? 'Its directory listing was reviewed by a partner.'
        : "Anthropic hasn't reviewed it, so continue only if you trust its author.";
  const lead = single
    ? `${x.title} isn't in your plugin sources yet. Skills Hub will add its GitHub repository as a source, then install it. ${trust} `
    : `Skills Hub will add this GitHub repository as a plugin source and list its ${plural(x.plugins.length, 'plugin')}. ${trust} `;
  let sec = verdictOf(x) === 'unchecked' ? null : await fullSecurity(x.id, x.security);
  let ack = null;
  const cmd = `claude plugin marketplace add ${x.repo}`;
  if (sec?.verdict === 'review') {
    if (!(await reviewDialog(x.repo, sec, { lead, cmd, ok: single ? 'Add and install anyway' : 'Add source anyway' }))) return;
    ack = sec.fingerprint;
  } else if (!(await confirmDialog({ title: `Add ${x.repo} as a plugin source?`, body: lead + (sec ? 'Its files passed the security check.' : 'Skills Hub will security-check its files first.'), cmd, ok: single ? 'Add and install' : 'Add source' }))) {
    return;
  }

  const row = rowState(x.id);
  row.busy = true;
  row.busyLabel = sec ? 'Adding source…' : 'Checking…';
  if (!sec) row.lines.push({ text: `Checking ${x.repo} for security issues…` });
  updateRow(x.id);

  let r;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      r = await api('/api/source', { repo: x.repo, key: x.id, ack });
    } catch (e) {
      row.lines.push({ text: e.message, cls: 'msg-error' });
      row.busy = false;
      toast(e.message, true);
      return updateRow(x.id);
    }
    if (r.security) x.security = { ...x.security, ...r.security };
    if (!r.needsAck) break;
    row.busy = false;
    updateRow(x.id);
    if (!(await reviewDialog(x.repo, r.security, { lead, cmd, ok: single ? 'Add and install anyway' : 'Add source anyway' }))) {
      row.lines.push({ text: 'Cancelled.' });
      return updateRow(x.id);
    }
    sec = r.security;
    ack = r.security.fingerprint;
    row.busy = true;
    row.busyLabel = 'Adding source…';
    updateRow(x.id);
  }
  row.busy = false;
  if (!r.ok) {
    row.lines.push({ text: r.message, cls: 'msg-error' });
    if (r.blocked) row.secOpen = true;
    toast(r.message, true);
    if (r.output) row.lines.push({ text: r.output });
    return updateRow(x.id);
  }
  row.lines.push({ text: `$ ${cmd}`, cls: 'cmd-line' });
  if (r.output) row.lines.push({ text: r.output });
  for (const p of r.plugins) upsert(p);
  row.lines.push({ text: `Added ${r.marketplace || x.repo} as a plugin source.`, cls: 'msg-ok' });
  const accepted = acceptedSet(sec || r.security);
  row.ackedFindings = accepted;

  let target = null;
  if (single) target = r.plugins.find((p) => p.name === x.name) || (r.plugins.length === 1 ? r.plugins[0] : null);
  else if (r.plugins.length === 1) target = r.plugins[0];

  if (target) {
    if (single) x.installId = target.id;
    return startInstall(target.id, x.id, accepted);
  }
  if (!r.plugins.length) row.lines.push({ text: 'That source has no plugins this Claude version can install.', cls: 'msg-error' });
  else {
    row.lines.push({ text: `${x.repo} has ${plural(r.plugins.length, 'plugin')}. Each was security-checked; install the ones you want.` });
    row.choices = r.plugins.map((p) => p.id);
  }
  updateRow(x.id);
  renderViews();
}

// ---------------------------------------------------------------- polling
let polling = null;
function pollWhileBusy() {
  if (polling) return;
  let lastDone = -1;
  polling = setInterval(async () => {
    try {
      const s = await api('/api/status');
      const busy = s.checking || s.scan?.running;
      if (!busy) {
        clearInterval(polling);
        polling = null;
        const before = ui.data.status.lastCheck;
        await loadCatalog();
        render();
        if (ui.data.status.lastCheck !== before) {
          const n = VIEWS.new.items(ui.data).length;
          toast(
            ui.data.status.lastError
              ? 'Check finished with a problem. See the note at the top.'
              : n
                ? `Check finished. ${plural(n, 'new skill')} passed the security check.`
                : 'Check finished. Nothing new since the last check.',
            Boolean(ui.data.status.lastError),
          );
        }
        return;
      }
      ui.data.status = { ...ui.data.status, ...s };
      renderStatus();
      // While the first sweep runs, refresh the list every so often so checked skills appear.
      if (s.scan?.running && s.scan.done - lastDone >= 40) {
        lastDone = s.scan.done;
        await loadCatalog();
        renderViews();
        renderFilters();
        renderHead();
        renderList();
      }
    } catch (e) {
      clearInterval(polling);
      polling = null;
      toast(e.message, true);
    }
  }, 3000);
}

async function checkNow() {
  try {
    ui.data.status = { ...ui.data.status, ...(await api('/api/check', {})), checking: true };
    renderStatus();
    pollWhileBusy();
  } catch (e) {
    toast(e.message, true);
  }
}

// ---------------------------------------------------------------- boot
async function boot() {
  try {
    await loadCatalog();
  } catch (e) {
    $('#check-status').textContent = e.message;
    $('#view-title').textContent = "Can't load skills";
    return;
  }
  initSystem();
  const fromHash = location.hash.slice(1);
  ui.view = VIEWS[fromHash] ? fromHash : VIEWS.new.items(ui.data).length ? 'new' : 'marketplace';
  render();
  if (ui.data.status.checking || ui.data.status.scan?.running) pollWhileBusy();

  let t;
  $('#q').addEventListener('input', (e) => {
    clearTimeout(t);
    t = setTimeout(() => {
      ui.q = e.target.value.trim();
      ui.shown = PAGE;
      if ((VIEWS[ui.view].guide || VIEWS[ui.view].builder) && ui.q) setView('marketplace');
      else renderList();
    }, 90);
  });
  $('#sort').addEventListener('change', (e) => {
    ui.sort[ui.view] = e.target.value;
    ui.shown = PAGE;
    renderList();
  });
  $('#more').addEventListener('click', () => {
    const first = ui.shown;
    ui.shown += PAGE;
    renderList();
    $('#list').children[first]?.querySelector('a, button')?.focus();
  });
  $('#check-now').addEventListener('click', checkNow);
  document.addEventListener('keydown', (e) => {
    if (e.key === '/' && !/^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement?.tagName)) {
      e.preventDefault();
      $('#q').focus();
    }
  });

  // Pick up the daily check while the page stays open.
  setInterval(async () => {
    try {
      const s = await api('/api/status');
      if (s.checking || s.scan?.running) {
        ui.data.status = { ...ui.data.status, ...s };
        renderStatus();
        pollWhileBusy();
      } else if (s.lastCheck !== ui.data.status.lastCheck) {
        await loadCatalog();
        render();
      }
    } catch {
      /* server restarting */
    }
  }, 10 * 60_000);
}

boot();
