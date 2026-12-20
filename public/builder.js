'use strict';
// The "Build a skill" screen. Uses helpers from app.js (h, $, api, toast, copyText, cmdBlock, confirmDialog, when, plural).

const B = { info: null, result: null, active: 0, dirty: false, busy: false, wired: false, saved: false, polling: null };

const STATUS_LABEL = { fail: 'Failed', warn: 'Warning', tip: 'Tip', pass: 'Passed' };

async function openBuilder() {
  if (!B.wired) wireBuilder();
  await refreshBuilderInfo();
}
window.openBuilder = openBuilder;

async function refreshBuilderInfo() {
  try {
    B.info = await api('/api/builder');
  } catch (e) {
    toast(e.message, true);
    return;
  }
  renderAiStatus();
  renderRulesStatus();
  if (!$('#b-rules').hidden) renderRules();
}

// ---------------------------------------------------------------- status lines
function renderAiStatus() {
  const a = B.info.ai;
  const el = $('#b-ai-status');
  el.replaceChildren();
  if (a.available) {
    el.append(h('span', { class: 'dot dot-on', 'aria-hidden': 'true' }), 'AI is on: ', h('strong', { text: a.label }), ` with ${a.model}.`);
  } else {
    el.append(h('span', { class: 'dot', 'aria-hidden': 'true' }), 'AI is off. ', a.reason || '', ' Templates and "Copy a prompt for Claude" still work.');
  }
  const ai = $('#b-ai');
  const tpl = $('#b-template');
  ai.hidden = !a.available;
  tpl.className = `btn ${a.available ? 'btn-quiet' : 'btn-install'}`;
}

function renderRulesStatus() {
  const g = B.info.guidelines;
  const el = $('#b-rules-status');
  el.replaceChildren(
    h('span', { class: 'dot dot-on', 'aria-hidden': 'true' }),
    'Every skill follows ',
    h('strong', { text: "Anthropic's current skill guidelines" }),
    g.checking ? ', which Skills Hub is checking for updates now.' : g.checkedAt ? `, checked ${when(g.checkedAt)}.` : '. They haven\'t been checked yet.',
  );
}

function renderRules() {
  const g = B.info.guidelines;
  const box = $('#b-rules');
  const kids = [];
  const by = g.digest.by === 'ai' ? `Summarised by Claude from the docs${g.digest.at ? `, ${dateOnly(g.digest.at)}` : ''}.` : 'Taken from the docs.';
  kids.push(h('h4', { text: 'Rules every skill here follows' }), h('p', { class: 'b-hint', text: by }), h('ul', { class: 'b-list' }, g.digest.bullets.map((b) => h('li', { text: b }))));
  kids.push(
    h('h4', { text: 'Limits the checks use' }),
    h(
      'ul',
      { class: 'b-list b-facts' },
      h('li', { text: `Name: up to ${g.facts.nameMax} characters; lowercase letters, numbers and hyphens; not ${g.facts.reservedWords.join(' or ')}.` }),
      h('li', { text: `Description: up to ${g.facts.descMax.toLocaleString('en')} characters (Claude Code shows up to ${g.facts.listingMax.toLocaleString('en')} with when_to_use).` }),
      h('li', { text: `Instructions: under ${g.facts.bodyLines} lines and about ${g.facts.bodyTokens.toLocaleString('en')} tokens.` }),
      h('li', { text: `Fields Claude Code reads: ${g.facts.knownFields.join(', ')}.` }),
      h('li', { text: `Fields allowed on claude.ai and the API: ${g.facts.portableFields.join(', ')}.` }),
    ),
    h('p', { class: 'b-hint', text: g.fromDocs.length ? `${plural(g.fromDocs.length, 'limit')} read straight from the docs; anything the docs don't state uses Skills Hub's built-in value.` : "Using Skills Hub's built-in values until the docs are checked." }),
  );
  kids.push(h('h4', { text: "Anthropic's checklist" }), h('p', { class: 'b-hint', text: 'Some of these need a person: review them before you share a skill.' }), h('ul', { class: 'b-list' }, g.checklist.map((c) => h('li', { text: c }))));
  kids.push(
    h('h4', { text: 'Sources' }),
    h(
      'ul',
      { class: 'b-list' },
      g.sources.map((s) =>
        h('li', null, h('a', { href: s.page, target: '_blank', rel: 'noopener noreferrer', text: s.title }), s.fetchedAt ? h('span', { class: 'b-opt', text: ` checked ${dateOnly(s.fetchedAt)}${s.changedAt && s.changedAt !== s.fetchedAt ? `, last changed ${dateOnly(s.changedAt)}` : ''}` }) : null),
      ),
    ),
  );
  if (g.history.length) {
    kids.push(
      h('h4', { text: 'Recent changes in the docs' }),
      h(
        'ul',
        { class: 'b-list' },
        g.history.map((c) => h('li', null, h('strong', { text: `${c.title}, ${dateOnly(c.at)}: ` }), [c.added.length ? `added ${c.added.join(', ')}` : null, c.removed.length ? `removed ${c.removed.join(', ')}` : null].filter(Boolean).join('; ') || 'wording changed')),
      ),
    );
  }
  if (g.errors.length) kids.push(h('p', { class: 'msg-error', text: `Last check: ${g.errors.join(' ')}` }));
  kids.push(
    h('p', { class: 'b-hint', text: 'Checked automatically once a week. When the docs change, the new limits and rules apply to every skill built or checked here.' }),
    h('button', { class: 'btn btn-quiet', type: 'button', disabled: g.checking, onclick: checkGuidelinesNow }, g.checking ? 'Checking…' : 'Check the docs for updates now'),
  );
  box.replaceChildren(...kids);
}

async function checkGuidelinesNow() {
  try {
    const r = await api('/api/guidelines/check', {});
    B.info.guidelines = r.guidelines;
    renderRulesStatus();
    renderRules();
    clearInterval(B.polling);
    B.polling = setInterval(async () => {
      await refreshBuilderInfo();
      if (!B.info.guidelines.checking) {
        clearInterval(B.polling);
        toast(B.info.guidelines.history[0]?.at === B.info.guidelines.checkedAt ? 'The skill docs changed. The new rules are in use.' : 'Checked the skill docs. Nothing changed.');
      }
    }, 3000);
  } catch (e) {
    toast(e.message, true);
  }
}

// ---------------------------------------------------------------- form
function readSpec() {
  const val = (id) => $(id).value.trim();
  return {
    purpose: val('#b-purpose'),
    when: val('#b-when'),
    name: val('#b-name'),
    steps: val('#b-steps'),
    output: val('#b-output'),
    example: val('#b-example'),
    args: val('#b-args'),
    commands: val('#b-commands'),
    invocation: document.querySelector('input[name="b-invoke"]:checked').value,
    target: document.querySelector('input[name="b-target"]:checked').value,
    access: { read: $('#b-read').checked, edit: $('#b-edit').checked, run: $('#b-run').checked, web: $('#b-web').checked },
    preapprove: $('#b-preapprove').checked,
  };
}

function formMessage(text, isError = false) {
  const el = $('#b-form-msg');
  el.textContent = text || '';
  el.classList.toggle('msg-error', isError);
}

function setBusy(on, label) {
  B.busy = on;
  for (const id of ['#b-ai', '#b-template', '#b-copy-prompt', '#b-paste-check']) $(id).disabled = on;
  const btn = label === 'ai' ? $('#b-ai') : label === 'template' ? $('#b-template') : null;
  if (btn) btn.textContent = on ? 'Writing…' : label === 'ai' ? 'Write it with AI' : 'Write it from a template';
}

async function generate(mode) {
  const spec = readSpec();
  if (spec.purpose.length < 10) {
    formMessage('Describe what the skill should do in a sentence or two.', true);
    $('#b-purpose').focus();
    return;
  }
  formMessage(mode === 'ai' ? 'Claude is writing the skill. This usually takes under a minute.' : '');
  setBusy(true, mode);
  try {
    const r = await api('/api/builder/generate', { spec, mode });
    showResult(r, spec.target);
    if (r.aiError) toast(`AI didn't work, so the template wrote it instead. ${r.aiError}`, true);
    formMessage('');
  } catch (e) {
    formMessage(e.message, true);
  } finally {
    setBusy(false, mode);
  }
}

async function copyPromptForClaude() {
  const spec = readSpec();
  if (spec.purpose.length < 10) {
    formMessage('Describe what the skill should do first.', true);
    $('#b-purpose').focus();
    return;
  }
  try {
    const { prompt } = await api('/api/builder/prompt', { spec });
    await copyText(prompt, $('#b-copy-prompt'));
    setTimeout(() => ($('#b-copy-prompt').textContent = 'Copy a prompt for Claude'), 1600);
    formMessage('Prompt copied. Paste it into a Claude conversation, then paste Claude\'s answer into "Check a skill you already have" below.');
  } catch (e) {
    formMessage(e.message, true);
  }
}

async function checkPasted() {
  const text = $('#b-paste-text').value;
  if (!text.trim()) {
    $('#b-paste-text').focus();
    return;
  }
  setBusy(true);
  try {
    const target = document.querySelector('input[name="b-target"]:checked').value;
    showResult(await api('/api/builder/parse', { text, target }), target);
  } catch (e) {
    toast(e.message, true);
  } finally {
    setBusy(false);
  }
}

// ---------------------------------------------------------------- result
function showResult(r, target) {
  B.result = { ...r, target };
  B.active = 0;
  B.dirty = false;
  B.saved = false;
  renderResult();
  const box = $('#b-result');
  box.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
  $('#b-result-title')?.focus();
}

function verdictLine(lint) {
  const s = lint.summary;
  if (!lint.ok) return h('p', { class: 'b-verdict b-verdict-fail' }, `✕ ${plural(s.fail, 'check')} failed. Fix ${s.fail === 1 ? 'it' : 'them'} in the editor, then check again before saving.`);
  if (s.warn) return h('p', { class: 'b-verdict b-verdict-warn' }, `⚠ Ready, with ${plural(s.warn, 'warning')} worth reading.`);
  return h('p', { class: 'b-verdict b-verdict-pass' }, `✓ Passes all ${s.pass} checks${s.tip ? `, with ${plural(s.tip, 'tip')}` : ''}.`);
}

function checkItem(c) {
  return h('li', { class: `b-check b-check-${c.status}` }, h('span', { class: 'sev', text: STATUS_LABEL[c.status] }), h('div', null, h('strong', { text: c.label }), c.detail ? h('p', { text: c.detail }) : null));
}

function renderResult() {
  const r = B.result;
  const lint = r.lint;
  const box = $('#b-result');
  box.hidden = false;
  const name = lint.meta.name || 'unnamed-skill';
  const source = r.by === 'ai' ? `Written by Claude (${r.model})` : r.by === 'pasted' ? 'Pasted in' : 'Built from the template';
  const kids = [
    h('h3', { id: 'b-result-title', tabindex: '-1', text: name }),
    h('p', { class: 'b-hint', text: `${source}. ${plural(r.files.length, 'file')}. Edit anything below, then check again.` }),
    verdictLine(lint),
  ];
  if (r.notes?.length) kids.push(h('ul', { class: 'b-list b-notes' }, r.notes.map((n) => h('li', { text: n }))));

  if (r.files.length > 1) {
    kids.push(
      h(
        'div',
        { class: 'b-tabs', role: 'tablist', 'aria-label': 'Skill files' },
        r.files.map((f, i) =>
          h('button', { class: 'b-tab', role: 'tab', type: 'button', 'aria-selected': String(i === B.active), onclick: () => ((B.active = i), renderResult()) }, f.path),
        ),
      ),
    );
  }
  const editor = h('textarea', { class: 'b-editor', spellcheck: 'false', 'aria-label': `Contents of ${r.files[B.active].path}`, rows: String(Math.min(32, Math.max(14, r.files[B.active].content.split('\n').length + 1))) });
  editor.value = r.files[B.active].content;
  editor.addEventListener('input', () => {
    r.files[B.active].content = editor.value;
    if (!B.dirty) {
      B.dirty = true;
      $('#b-recheck').textContent = 'Check my edits';
      $('#b-recheck').className = 'btn btn-install';
    }
  });
  kids.push(editor);

  const canSave = lint.ok && !B.saved;
  kids.push(
    h(
      'div',
      { class: 'b-actions' },
      h('button', { id: 'b-recheck', class: 'btn btn-quiet', type: 'button', onclick: recheck }, 'Check again'),
      h('button', { class: 'btn btn-quiet', type: 'button', onclick: (e) => copyText(r.files[B.active].content, e.currentTarget) }, 'Copy'),
      h('button', { class: 'btn btn-quiet', type: 'button', onclick: downloadSkillFile }, 'Download SKILL.md'),
      h('button', { class: 'btn btn-quiet', type: 'button', onclick: downloadZip }, 'Download folder (.zip)'),
      h('button', { class: `btn ${canSave ? 'btn-install' : 'btn-quiet'}`, type: 'button', disabled: !canSave, title: lint.ok ? null : 'Fix the failed checks first', onclick: saveSkill }, B.saved ? '✓ Saved' : 'Save to my skills folder'),
    ),
  );
  if (!lint.ok) kids.push(h('p', { class: 'b-hint', text: "Saving is off until every check passes. You can still copy or download it, but don't use it as is." }));

  const groups = ['fail', 'warn', 'tip'].map((s) => lint.checks.filter((c) => c.status === s)).filter((g) => g.length);
  if (groups.length) kids.push(h('h4', { text: 'What to look at' }), h('ul', { class: 'b-checks-list', role: 'list' }, groups.flat().map(checkItem)));
  const passed = lint.checks.filter((c) => c.status === 'pass');
  kids.push(h('details', { class: 'b-passed' }, h('summary', null, `${plural(passed.length, 'check')} passed`), h('ul', { class: 'b-checks-list', role: 'list' }, passed.map(checkItem))));

  if (lint.security.findings.length) {
    kids.push(h('h4', { text: 'Security findings' }), h('ul', { class: 'findings', role: 'list' }, lint.security.findings.map(findingEl)));
  }

  if (r.testPrompts?.length) {
    kids.push(
      h('h4', { text: 'Try it' }),
      h('p', { class: 'b-hint', text: 'Once saved, start a new Claude session and try these. Anthropic recommends at least three test requests, including one that should not use the skill.' }),
      h('ul', { class: 'b-list b-tests' }, r.testPrompts.map((t) => h('li', null, cmdBlock(t)))),
    );
  }
  const s = sys();
  kids.push(
    h('h4', { text: 'Use it' }),
    systemSwitch('builder'),
    h('p', { class: 'b-hint' }, 'Save it here, or unzip the downloaded folder to ', h('code', { text: s.skill(name) }), ' (every project) or ', h('code', { text: `${s.projectSkills}${s.sep}${name}` }), ` (one project). Then type /${name} in Claude, or let Claude use it when a request matches.`),
    s.label !== 'Windows' ? null : h('p', { class: 'b-hint' }, 'In PowerShell: ', h('code', { text: `Expand-Archive "$HOME\\Downloads\\${name}.zip" "$HOME\\.claude\\skills"` })),
    s.label === 'Windows' ? null : h('p', { class: 'b-hint' }, `In ${s.shell}: `, h('code', { text: `mkdir -p ~/.claude/skills && unzip ~/Downloads/${name}.zip -d ~/.claude/skills` })),
  );
  box.replaceChildren(...kids);
}

async function recheck() {
  const r = B.result;
  try {
    const lint = await api('/api/builder/check', { files: r.files, target: r.target });
    if (B.dirty) r.notes = []; // notes described the generated version, not the edited one
    r.lint = lint;
    r.files = lint.files;
    B.dirty = false;
    B.saved = false;
    renderResult();
    toast(lint.ok ? (lint.summary.warn ? `Checked: ${plural(lint.summary.warn, 'warning')} left.` : 'Checked: everything passes.') : `Checked: ${plural(lint.summary.fail, 'check')} still failing.`, !lint.ok);
  } catch (e) {
    toast(e.message, true);
  }
}

function download(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: filename, hidden: true });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function downloadSkillFile() {
  const f = B.result.files.find((x) => x.path === 'SKILL.md');
  download(new Blob([f.content], { type: 'text/markdown;charset=utf-8' }), 'SKILL.md');
  if (B.dirty) toast('Downloaded your edited version. It hasn\'t been checked since you changed it.', true);
}

function downloadZip() {
  const name = B.result.lint.meta.name || 'skill';
  download(makeZip(B.result.files.map((f) => ({ name: `${name}/${f.path}`, text: f.content }))), `${name}.zip`);
  if (B.dirty) toast('Downloaded your edited version. It hasn\'t been checked since you changed it.', true);
}

async function saveSkill() {
  if (B.dirty) {
    await recheck();
    if (!B.result.lint.ok) return;
  }
  const name = B.result.lint.meta.name;
  const dir = `${B.info?.skillsDir || '~/.claude/skills'}/${name}`;
  const ok = await confirmDialog({
    title: `Save ${name} to your skills folder?`,
    body: `Skills Hub writes ${plural(B.result.files.length, 'file')} to ${dir}. Claude Code then offers it in every project. You can remove it later from Installed.`,
    ok: 'Save',
  });
  if (!ok) return;
  try {
    const r = await api('/api/builder/save', { files: B.result.files, target: B.result.target });
    B.saved = true;
    renderResult();
    toast(r.message);
  } catch (e) {
    toast(e.message, true);
  }
}

// ---------------------------------------------------------------- AI settings
function fillAiDialog() {
  const c = B.info.ai.config;
  for (const r of document.querySelectorAll('input[name="ai-provider"]')) r.checked = r.value === c.provider;
  for (const r of document.querySelectorAll('input[name="ai-auth"]')) r.checked = r.value === c.foundry.auth;
  $('#ai-resource').value = c.foundry.resource || '';
  $('#ai-model').value = c.model || '';
  $('#ai-fallback').value = c.fallbackModel || '';
  $('#ai-fkey').value = '';
  $('#ai-akey').value = '';
  $('#ai-fkey-state').textContent = c.foundry.hasKey ? 'Saved. Leave empty to keep it.' : '';
  $('#ai-akey-state').textContent = c.anthropic.hasKey ? 'Saved. Leave empty to keep it.' : '';
  $('#ai-file').textContent = c.configFile;
  syncAiDialog();
  aiMessage(B.info.ai.available ? `Working now: ${B.info.ai.label}.` : B.info.ai.reason || '');
}

function syncAiDialog() {
  const p = document.querySelector('input[name="ai-provider"]:checked')?.value || 'auto';
  $('#ai-foundry').hidden = !(p === 'foundry' || p === 'auto');
  $('#ai-anthropic').hidden = !(p === 'anthropic' || p === 'auto');
  $('#ai-fkey-wrap').hidden = document.querySelector('input[name="ai-auth"]:checked')?.value !== 'key';
}

function aiMessage(text, isError = false) {
  $('#ai-msg').textContent = text;
  $('#ai-msg').classList.toggle('msg-error', isError);
}

async function saveAi() {
  const patch = {
    provider: document.querySelector('input[name="ai-provider"]:checked')?.value || 'auto',
    model: $('#ai-model').value.trim(),
    fallbackModel: $('#ai-fallback').value.trim(),
    foundry: { resource: $('#ai-resource').value.trim(), auth: document.querySelector('input[name="ai-auth"]:checked')?.value || 'azure-cli', apiKey: $('#ai-fkey').value.trim() || undefined },
    anthropic: { apiKey: $('#ai-akey').value.trim() || undefined },
  };
  const r = await api('/api/ai/config', patch);
  B.info.ai = r.ai;
  renderAiStatus();
  fillAiDialog();
  return r.ai;
}

// ---------------------------------------------------------------- wiring
function wireBuilder() {
  B.wired = true;
  $('#b-form').addEventListener('submit', (e) => {
    e.preventDefault();
    if (!B.busy) generate(e.submitter?.dataset.mode === 'ai' ? 'ai' : 'template');
  });
  $('#b-copy-prompt').addEventListener('click', copyPromptForClaude);
  $('#b-paste-check').addEventListener('click', checkPasted);
  const syncRun = () => ($('#b-commands-wrap').hidden = !$('#b-run').checked);
  $('#b-run').addEventListener('change', syncRun);
  syncRun();
  $('#b-rules-toggle').addEventListener('click', (e) => {
    const open = $('#b-rules').hidden;
    $('#b-rules').hidden = !open;
    e.currentTarget.setAttribute('aria-expanded', String(open));
    e.currentTarget.textContent = open ? 'Hide best practices' : 'Show best practices';
    if (open) renderRules();
  });
  $('#b-ai-settings').addEventListener('click', () => {
    fillAiDialog();
    $('#ai-dialog').showModal();
  });
  for (const el of document.querySelectorAll('input[name="ai-provider"], input[name="ai-auth"]')) el.addEventListener('change', syncAiDialog);
  $('#ai-save').addEventListener('click', async () => {
    try {
      const ai = await saveAi();
      aiMessage(ai.available ? `Saved. Working now: ${ai.label}.` : `Saved. ${ai.reason}`, !ai.available);
    } catch (e) {
      aiMessage(e.message, true);
    }
  });
  $('#ai-test').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = 'Testing…';
    try {
      await saveAi();
      const r = await api('/api/ai/test', {});
      aiMessage(r.ok ? `Connected: ${r.model} answered in ${(r.ms / 1000).toFixed(1)} s.` : r.error, !r.ok);
    } catch (err) {
      aiMessage(err.message, true);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Test connection';
    }
  });
}
