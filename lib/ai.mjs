/**
 * Optional AI for Skills Hub, using Anthropic's official SDKs.
 *
 * Providers:
 *   foundry    Claude on Microsoft Foundry. Signs in with your Azure CLI login (az login)
 *              or a Foundry API key.
 *   anthropic  The Claude API. Uses ANTHROPIC_API_KEY / ANTHROPIC_AUTH_TOKEN, an
 *              `ant auth login` profile, or a key saved here.
 *
 * Settings live in ~/.config/skills-hub/ai.json (readable only by you), outside the project
 * folder, and keys are never sent back to the browser. Everything works without AI; when the
 * SDKs aren't installed or nothing is set up, callers fall back to templates.
 */
import { readFile, writeFile, mkdir, chmod } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

const HOME = os.homedir();
const CONFIG_DIR = path.join(HOME, '.config', 'skills-hub');
const CONFIG_FILE = path.join(CONFIG_DIR, 'ai.json');
const DEFAULT_MODEL = 'claude-opus-5-5';
const DEFAULT_FALLBACK = 'claude-opus-4-8';
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{1,80}$/;
const RESOURCE_RE = /^[A-Za-z0-9][A-Za-z0-9-]{1,62}$/;

const DEFAULTS = {
  provider: 'auto', // auto | foundry | anthropic | off
  model: DEFAULT_MODEL,
  fallbackModel: DEFAULT_FALLBACK,
  foundry: { resource: '', auth: 'azure-cli', apiKey: '' }, // auth: azure-cli | key
  anthropic: { apiKey: '' },
};

let cache = null;

export async function loadConfig() {
  if (cache) return cache;
  try {
    const saved = JSON.parse(await readFile(CONFIG_FILE, 'utf8'));
    cache = { ...DEFAULTS, ...saved, foundry: { ...DEFAULTS.foundry, ...saved.foundry }, anthropic: { ...DEFAULTS.anthropic, ...saved.anthropic } };
  } catch {
    cache = structuredClone(DEFAULTS);
    // First run: pick up Foundry settings if the environment has them.
    if (process.env.ANTHROPIC_FOUNDRY_RESOURCE && RESOURCE_RE.test(process.env.ANTHROPIC_FOUNDRY_RESOURCE)) cache.foundry.resource = process.env.ANTHROPIC_FOUNDRY_RESOURCE;
  }
  return cache;
}

/** Merges a change from the settings form. An empty key field keeps the saved key. */
export async function saveConfig(patch) {
  const cfg = structuredClone(await loadConfig());
  if (patch.provider != null) {
    if (!['auto', 'foundry', 'anthropic', 'off'].includes(patch.provider)) throw new Error('Unknown AI provider.');
    cfg.provider = patch.provider;
  }
  for (const k of ['model', 'fallbackModel']) {
    if (patch[k] == null) continue;
    const v = String(patch[k]).trim();
    if (v && !MODEL_RE.test(v)) throw new Error(`"${v}" isn't a valid model or deployment name.`);
    cfg[k] = v || (k === 'model' ? DEFAULT_MODEL : '');
  }
  if (patch.foundry) {
    const r = String(patch.foundry.resource ?? cfg.foundry.resource).trim();
    if (r && !RESOURCE_RE.test(r)) throw new Error('A Foundry resource name has only letters, numbers and hyphens.');
    cfg.foundry.resource = r;
    if (patch.foundry.auth) {
      if (!['azure-cli', 'key'].includes(patch.foundry.auth)) throw new Error('Unknown Foundry sign-in method.');
      cfg.foundry.auth = patch.foundry.auth;
    }
    if (patch.foundry.apiKey) cfg.foundry.apiKey = String(patch.foundry.apiKey).trim().slice(0, 500);
    if (patch.foundry.clearKey) cfg.foundry.apiKey = '';
  }
  if (patch.anthropic) {
    if (patch.anthropic.apiKey) cfg.anthropic.apiKey = String(patch.anthropic.apiKey).trim().slice(0, 500);
    if (patch.anthropic.clearKey) cfg.anthropic.apiKey = '';
  }
  await mkdir(CONFIG_DIR, { recursive: true, mode: 0o700 });
  await writeFile(CONFIG_FILE, JSON.stringify(cfg, null, 2), { mode: 0o600 });
  await chmod(CONFIG_FILE, 0o600).catch(() => {});
  cache = cfg;
  tokenCache = null;
  return cfg;
}

export function publicConfig(cfg) {
  return {
    provider: cfg.provider,
    model: cfg.model,
    fallbackModel: cfg.fallbackModel,
    foundry: { resource: cfg.foundry.resource, auth: cfg.foundry.auth, hasKey: Boolean(cfg.foundry.apiKey) },
    anthropic: { hasKey: Boolean(cfg.anthropic.apiKey) },
    configFile: CONFIG_FILE,
  };
}

// ---------------------------------------------------------------- SDKs (optional)
let sdkPromise = null;
function loadSdk() {
  sdkPromise ||= Promise.all([
    import('@anthropic-ai/sdk'),
    import('@anthropic-ai/foundry-sdk'),
    import('@anthropic-ai/sdk/helpers/beta/json-schema'),
  ])
    .then(([core, foundry, schema]) => ({
      Anthropic: core.default,
      betaRefusalFallbackMiddleware: core.betaRefusalFallbackMiddleware,
      AnthropicFoundry: foundry.AnthropicFoundry,
      betaJSONSchemaOutputFormat: schema.betaJSONSchemaOutputFormat,
    }))
    .catch(() => null);
  return sdkPromise;
}

// ---------------------------------------------------------------- Azure CLI sign-in
let tokenCache = null;
function azBinary() {
  if (process.platform === 'win32') return null;
  return ['/opt/homebrew/bin/az', '/usr/local/bin/az', '/usr/bin/az'].find((p) => existsSync(p)) || 'az';
}

function runAz(args) {
  return new Promise((resolve, reject) => {
    const [cmd, argv] = process.platform === 'win32' ? ['cmd.exe', ['/d', '/s', '/c', 'az', ...args]] : [azBinary(), args];
    execFile(cmd, argv, { timeout: 30_000, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) return reject(new Error(String(stderr || err.message).trim().split('\n').pop().slice(0, 200) || 'az failed'));
      resolve(String(stdout));
    });
  });
}

/** Bearer token for Foundry from `az account get-access-token`, cached until shortly before it expires. */
async function azureToken() {
  if (tokenCache && tokenCache.expires - Date.now() > 5 * 60_000) return tokenCache.token;
  const out = await runAz(['account', 'get-access-token', '--scope', 'https://ai.azure.com/.default', '--query', '{t:accessToken,e:expires_on}', '-o', 'json']);
  const j = JSON.parse(out);
  if (!j.t) throw new Error('Azure CLI returned no token. Run "az login".');
  tokenCache = { token: j.t, expires: Number(j.e) * 1000 || Date.now() + 30 * 60_000 };
  return j.t;
}

async function azSignedIn() {
  try {
    await runAz(['account', 'show', '--query', 'id', '-o', 'tsv']);
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- status
const anthropicEnv = () => Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN || existsSync(path.join(HOME, '.config', 'anthropic')));

/** Which provider would be used, or why none is available. Cheap; makes no API calls. */
export async function aiStatus() {
  const cfg = await loadConfig();
  const sdk = await loadSdk();
  const base = { config: publicConfig(cfg), sdkInstalled: Boolean(sdk) };
  if (!sdk) return { ...base, available: false, reason: 'The Anthropic SDKs aren\'t installed. Run "npm install" in the skills-hub folder.' };
  if (cfg.provider === 'off') return { ...base, available: false, reason: 'AI is turned off in settings.' };

  const foundryReady = async () => {
    if (!cfg.foundry.resource && !process.env.ANTHROPIC_FOUNDRY_RESOURCE) return 'No Foundry resource name is set.';
    if (cfg.foundry.auth === 'key') return cfg.foundry.apiKey || process.env.ANTHROPIC_FOUNDRY_API_KEY ? null : 'No Foundry API key is saved.';
    return (await azSignedIn()) ? null : 'The Azure CLI isn\'t signed in. Run "az login".';
  };
  const anthropicReady = () => (cfg.anthropic.apiKey || anthropicEnv() ? null : 'No Claude API key or "ant auth login" sign-in was found.');

  let provider = null;
  let reason = null;
  if (cfg.provider === 'foundry') {
    reason = await foundryReady();
    provider = reason ? null : 'foundry';
  } else if (cfg.provider === 'anthropic') {
    reason = anthropicReady();
    provider = reason ? null : 'anthropic';
  } else {
    const f = await foundryReady();
    const a = anthropicReady();
    provider = !f ? 'foundry' : !a ? 'anthropic' : null;
    reason = provider ? null : 'Nothing is set up yet. Connect Microsoft Foundry or the Claude API in AI settings.';
  }
  const label = provider === 'foundry' ? `Microsoft Foundry (${cfg.foundry.resource || process.env.ANTHROPIC_FOUNDRY_RESOURCE}, ${cfg.foundry.auth === 'key' ? 'API key' : 'Azure sign-in'})` : provider === 'anthropic' ? 'Claude API' : null;
  return { ...base, available: Boolean(provider), provider, label, model: cfg.model, reason };
}

// ---------------------------------------------------------------- calls
async function client(provider, cfg, sdk) {
  if (provider === 'anthropic') return new sdk.Anthropic(cfg.anthropic.apiKey ? { apiKey: cfg.anthropic.apiKey } : {});
  // Foundry has no server-side refusal fallback, so the SDK's client-side middleware retries a
  // refused request on the fallback deployment.
  const fallback = cfg.fallbackModel && cfg.fallbackModel !== cfg.model ? [sdk.betaRefusalFallbackMiddleware([{ model: cfg.fallbackModel }])] : [];
  const resource = cfg.foundry.resource || process.env.ANTHROPIC_FOUNDRY_RESOURCE;
  return cfg.foundry.auth === 'key'
    ? new sdk.AnthropicFoundry({ resource, apiKey: cfg.foundry.apiKey || process.env.ANTHROPIC_FOUNDRY_API_KEY, middleware: fallback })
    : new sdk.AnthropicFoundry({ resource, azureADTokenProvider: azureToken, middleware: fallback });
}

function friendlyError(e, sdk, provider) {
  const A = sdk.Anthropic;
  const where = provider === 'foundry' ? 'Microsoft Foundry' : 'the Claude API';
  if (e instanceof A.AuthenticationError) return `${where} didn't accept the sign-in. ${provider === 'foundry' ? 'Check the API key, or run "az login" again.' : 'Check the API key, or run "ant auth login".'}`;
  if (e instanceof A.PermissionDeniedError) return `Your account isn't allowed to use this model on ${where}. ${provider === 'foundry' ? 'It needs the "Azure AI User" role on the resource.' : ''}`.trim();
  if (e instanceof A.NotFoundError) return `${where} has no model or deployment named that. Check the model name in AI settings.`;
  if (e instanceof A.RateLimitError) return `${where} is rate-limiting requests. Try again in a minute.`;
  if (e instanceof A.BadRequestError) return `${where} rejected the request: ${String(e.message).slice(0, 200)}`;
  if (e instanceof A.APIConnectionError) return `Couldn't reach ${where}. Check your internet connection${provider === 'foundry' ? ' and the resource name' : ''}.`;
  if (e instanceof A.APIError) return `${where} returned an error (${e.status ?? 'unknown'}): ${String(e.message).slice(0, 200)}`;
  return String(e?.message || e).slice(0, 300);
}

/**
 * Asks Claude for JSON matching `schema` (structured outputs). Returns { data, model, provider, usage }.
 * Throws an Error with a user-facing message when AI isn't available or the call fails.
 */
export async function generateJSON({ system, user, schema, maxTokens = 16000, effort = 'high' }) {
  const status = await aiStatus();
  if (!status.available) throw Object.assign(new Error(status.reason), { code: 'unavailable' });
  const cfg = await loadConfig();
  const sdk = await loadSdk();
  const c = await client(status.provider, cfg, sdk);
  const params = {
    model: cfg.model,
    max_tokens: maxTokens,
    system,
    messages: [{ role: 'user', content: user }],
    thinking: { type: 'adaptive' },
    output_config: { effort, format: sdk.betaJSONSchemaOutputFormat(schema) },
  };
  // On the Claude API, a refused request is retried server-side on a model chosen by category.
  if (status.provider === 'anthropic') Object.assign(params, { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' });
  let res;
  try {
    res = await c.beta.messages.parse(params);
  } catch (e) {
    throw Object.assign(new Error(friendlyError(e, sdk, status.provider)), { code: 'api' });
  }
  if (res.stop_reason === 'refusal') throw Object.assign(new Error(`Claude declined this request${res.stop_details?.explanation ? `: ${res.stop_details.explanation}` : '.'}`), { code: 'refusal' });
  if (res.stop_reason === 'max_tokens') throw Object.assign(new Error('The answer was too long and got cut off. Ask for a smaller skill.'), { code: 'truncated' });
  if (!res.parsed_output) throw Object.assign(new Error("Claude's answer couldn't be read as the expected format."), { code: 'parse' });
  return { data: res.parsed_output, model: res.model, provider: status.provider, usage: res.usage };
}

/** One tiny request to confirm the settings work. */
export async function testConnection() {
  const t0 = Date.now();
  const r = await generateJSON({
    system: 'You check that a connection works.',
    user: 'Reply with ok set to true.',
    schema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false },
    maxTokens: 2000,
    effort: 'low',
  });
  return { ok: r.data.ok === true, model: r.model, provider: r.provider, ms: Date.now() - t0 };
}
