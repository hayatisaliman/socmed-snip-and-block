import { CACHE_KEYS, getSettings, saveSettings } from '../lib/store.js';
import { PLATFORM_IDS, platformLabel } from '../lib/platforms.js';
import { listModels, isModelId, isTextModel } from '../lib/gemini.js';
import { $, h, call, showError, flash } from './ui.js';

const MODEL_LIST_TTL = 10 * 60000;
const POSTS_MIN = 30;
const POSTS_MAX = 200;
const POSTS_DEFAULT = 100;

const keyTag = apiKey => apiKey.slice(-6);

const clampNum = (v, min, max, fallback) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

// loadModelList — cached per API key for MODEL_LIST_TTL
async function loadModelList(apiKey) {
  let { modelList } = await chrome.storage.local.get('modelList');
  const fresh = modelList?.key === keyTag(apiKey) && Date.now() - modelList.at < MODEL_LIST_TTL;
  if (!apiKey || fresh) return modelList;
  if (modelList?.key !== keyTag(apiKey)) $('model-note').textContent = 'Loading models…';
  try {
    modelList = { key: keyTag(apiKey), at: Date.now(), models: await listModels(apiKey) };
    await chrome.storage.local.set({ modelList });
    $('model-note').textContent = '';
  } catch (e) {
    $('model-note').textContent = `Couldn't load models: ${e.message}`;
  }
  return modelList;
}

export async function fillModels(apiKey, chosen) {
  const modelList = await loadModelList(apiKey);
  const { goneModels = [] } = await chrome.storage.local.get('goneModels');
  const models = (modelList?.models || []).filter(m => isTextModel(m) && !goneModels.includes(m.id));
  if (isModelId(chosen) && !models.some(m => m.id === chosen)) models.unshift({ id: chosen, label: chosen });
  const sel = $('model');
  sel.replaceChildren(h('option', { value: 'auto' }, 'Auto (switches if one is busy or at its limit)'),
    ...models.map(m => h('option', { value: m.id }, `${m.label} · ${m.id}`)));
  sel.value = isModelId(chosen) ? chosen : 'auto';
}

async function fillAiSettings() {
  const s = await getSettings();
  $('api-key').value = s.apiKey;
  await fillModels(s.apiKey, s.model);
  $('per-platform').value = s.postsPerPlatform;
}

async function saveAi() {
  const s = await getSettings();
  s.apiKey = $('api-key').value.trim();
  s.model = $('model').value || 'auto';
  s.postsPerPlatform = clampNum($('per-platform').value, POSTS_MIN, POSTS_MAX, POSTS_DEFAULT);
  await saveSettings(s);
  $('per-platform').value = s.postsPerPlatform;
  flash($('save-ai'), 'Saved');
  await fillModels(s.apiKey, s.model);
}

async function saveModel() {
  const s = await getSettings();
  s.model = $('model').value || 'auto';
  await saveSettings(s);
  flash($('save-ai'), 'Saved');
}

function toggleKey() {
  const input = $('api-key');
  const show = input.type === 'password';
  input.type = show ? 'text' : 'password';
  $('toggle-key').textContent = show ? 'Hide' : 'Show';
}

async function signOut(p) {
  const name = platformLabel(p);
  if (!confirm(`Sign out of ${name} in this browser? The crawler can't read ${name} until you sign in again.`)) return;
  await call({ type: 'signout', platform: p }).catch(showError);
  renderSignIn();
}

export async function renderSignIn() {
  const status = await call({ type: 'signin:status' }).catch(() => null);
  for (const p of PLATFORM_IDS) {
    const signedIn = Boolean(status?.[p]);
    $(`signin-${p}`).replaceChildren(h('span', { class: signedIn ? 'pill ok' : 'pill' }, signedIn ? 'Connected' : 'Not connected'));
    const btn = $(`login-${p}`);
    btn.textContent = signedIn ? 'Sign out' : 'Sign in';
    btn.className = signedIn ? 'btn sm' : 'btn sm primary';
    btn.onclick = signedIn
      ? () => signOut(p)
      : () => call({ type: 'open:login', platform: p }).then(renderSignIn, showError);
  }
}

const fmtBytes = bytes => (bytes > 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.ceil(bytes / 1024)} KB`);

export async function renderCache() {
  const bytes = await chrome.storage.local.getBytesInUse(CACHE_KEYS);
  $('cache-size').textContent = bytes ? fmtBytes(bytes) : 'Empty';
  $('clear-cache').disabled = !bytes;
}

async function clearCache() {
  if (!confirm('Clear saved posts and the organized list? This doesn\'t give back any runs.')) return;
  await call({ type: 'cache:clear' });
  renderCache();
}

export async function renderRunLog() {
  const { lastRun } = await chrome.storage.local.get('lastRun');
  $('run-log').textContent = lastRun ? `Run at ${new Date(lastRun.startedAt).toLocaleString()}\n${lastRun.lines.join('\n')}` : 'No run yet.';
  $('copy-run-log').disabled = !lastRun;
}

async function copyRunLog() {
  await navigator.clipboard.writeText($('run-log').textContent);
  flash($('copy-run-log'), 'Copied');
}

export function initSettings() {
  $('save-ai').onclick = saveAi;
  $('model').onchange = saveModel;
  $('toggle-key').onclick = toggleKey;
  $('clear-cache').onclick = clearCache;
  $('copy-run-log').onclick = copyRunLog;
  fillAiSettings();
}
