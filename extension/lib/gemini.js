const API = 'https://generativelanguage.googleapis.com/v1beta';

export const CATEGORIES = ['Opinion', 'Tech', 'AI', 'Politics', 'Business', 'Finance', 'World', 'Science', 'Sports', 'Entertainment', 'Culture', 'Life', 'Humor', 'Other'];

const SYSTEM = `You organize every post from a person's X and Threads feed. Input is JSON posts. Never drop a post.
1. Put posts about the same story, news, event, release or topic into one group, even when different people wrote them differently. Most posts will be alone in their group.
2. lead: the clearest, most informative post of the group. similar: ids of the other posts in the group.
3. category: one of ${CATEGORIES.join(', ')}.
Opinion: a person sharing their own view, take or experience (in Malay or English), not news or announcements.
4. score 1-100: how interesting the group is. For Opinion, posts in Malay (Bahasa Melayu, including casual Malaysian slang) and posts with many likes and replies score higher.
Every input id must appear exactly once, as a lead or in similar. No other text.`;

const READ_RULE = `
The input is an object: posts holds the posts; read holds short texts of stories the person already read in earlier runs.
5. old: true only when the group reports the same specific story, event, release or announcement as an item in read, even if worded differently. Same topic, person or theme with new information is not old. If unsure, false.`;

const SCHEMA = {
  type: 'OBJECT',
  properties: {
    groups: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          category: { type: 'STRING' },
          score: { type: 'INTEGER' },
          lead: { type: 'STRING' },
          similar: { type: 'ARRAY', items: { type: 'STRING' } },
          old: { type: 'BOOLEAN' },
        },
        required: ['category', 'score', 'lead', 'similar'],
      },
    },
  },
  required: ['groups'],
};

const clip = (s, n) => (s && s.length > n ? s.slice(0, n) + '…' : s || '');

export function compactPosts(posts, now = Date.now()) {
  return posts.map((p, i) => {
    const o = { id: `p${i + 1}`, src: p.platform === 'x' ? 'X' : 'T', h: p.createdAt ? Math.round((now - p.createdAt) / 36e5) : null };
    o.text = clip(p.text, 300);
    if (p.quoted) o.q = clip(p.quoted.text, 120);
    o.eng = [p.metrics.likes, p.metrics.reposts, p.metrics.replies, p.metrics.views].join('/');
    return o;
  });
}

export function thinkingConfig(model) {
  if (/^gemini-2\.5-flash/.test(model)) return { thinkingBudget: 0 };
  if (/^gemini-[3-9]/.test(model)) return { thinkingLevel: 'minimal' };
  return null;
}

export function buildRequest(posts, model = '', read = []) {
  const generationConfig = { responseMimeType: 'application/json', responseSchema: SCHEMA, temperature: 0.2 };
  const thinking = thinkingConfig(model);
  if (thinking) generationConfig.thinkingConfig = thinking;
  const compact = compactPosts(posts);
  return {
    systemInstruction: { parts: [{ text: SYSTEM + (read.length ? READ_RULE : '') + '\nPost fields: src X or T(hreads), h hours old, q quoted text, eng likes/reposts/replies/views.' }] },
    contents: [{ role: 'user', parts: [{ text: JSON.stringify(read.length ? { posts: compact, read } : compact) }] }],
    generationConfig,
  };
}

// toDigestItems — every post ends up exactly once, as a group lead or under similar
export function toDigestItems(groups, posts) {
  const byId = new Map(posts.map((p, i) => [`p${i + 1}`, p]));
  const used = new Set();
  const items = [];
  for (const g of groups || []) {
    const ids = [g.lead, ...(g.similar || [])].filter(id => byId.has(id) && !used.has(id));
    if (!ids.length) continue;
    ids.forEach(id => used.add(id));
    const category = CATEGORIES.find(c => c.toLowerCase() === String(g.category || '').trim().toLowerCase()) || 'Other';
    items.push({ category, score: Number(g.score) || 0, post: byId.get(ids[0]), similar: ids.slice(1).map(id => byId.get(id)), ...(g.old === true ? { old: true } : {}) });
  }
  for (const post of rankByEngagement(posts.filter((_, i) => !used.has(`p${i + 1}`)))) {
    items.push({ category: 'Other', score: 0, post, similar: [], unsorted: true });
  }
  return items.sort((a, b) => b.score - a.score);
}

// rankByEngagement — percentile within each platform, so X's bigger numbers don't crowd out Threads
export function rankByEngagement(posts) {
  const raw = p => p.metrics.likes + 3 * p.metrics.reposts + 2 * p.metrics.replies + p.metrics.views / 200;
  const pct = new Map();
  for (const platform of ['x', 'threads']) {
    const list = posts.filter(p => p.platform === platform).sort((a, b) => raw(a) - raw(b));
    list.forEach((p, i) => pct.set(p, list.length > 1 ? i / (list.length - 1) : 1));
  }
  return [...posts].sort((a, b) => pct.get(b) - pct.get(a));
}

class GeminiError extends Error {}

function friendlyError(status, message) {
  if (status === 400 && /api key/i.test(message)) return 'Your Gemini API key isn\'t valid. Check it in Settings.';
  if (status === 403) return 'Gemini refused this API key. Check it in Settings.';
  if (status === 404) return 'This Gemini model is no longer available. Choose Auto or another model in Settings.';
  if (status === 429) return 'Gemini\'s free quota for this model is used up for now. Retrying doesn\'t use up a run.';
  if (status >= 500) return 'Gemini is busy right now.';
  return `Gemini error ${status}: ${message}`;
}

const TIMEOUT_MS = 90000;

async function call(path, apiKey, init = {}) {
  const timeout = AbortSignal.timeout(init.timeout || TIMEOUT_MS);
  const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
  let res;
  try {
    res = await fetch(`${API}/${path}`, {
      ...init,
      signal,
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey, ...(init.headers || {}) },
    });
  } catch (e) {
    if (init.signal?.aborted) throw e;
    const err = new GeminiError(timeout.aborted ? 'Gemini took too long to answer.' : 'Couldn\'t reach Gemini. Check your connection.');
    err.status = timeout.aborted ? 504 : 0;
    throw err;
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new GeminiError(friendlyError(res.status, data.error?.message || res.statusText));
    err.status = res.status;
    err.detail = `${res.status} ${data.error?.status || ''} ${String(data.error?.message || res.statusText).slice(0, 300)}`.replace(/\s+/g, ' ');
    throw err;
  }
  return data;
}

export const isModelId = m => typeof m === 'string' && /^[a-z][a-z0-9.]*-[a-z0-9.-]+$/.test(m);

// listModels — text models this key can call, as { id, label }
export async function listModels(apiKey) {
  const data = await call('models?pageSize=200', apiKey, { timeout: 20000 });
  return (data.models || [])
    .filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
    .map(m => ({ id: m.name.replace(/^models\//, ''), label: m.displayName || m.name }))
    .filter(isTextModel);
}

// isTextModel — Gemini text models; no image, audio, live, embedding or other special models
export const isTextModel = m => isModelId(m.id) && !/latest/.test(m.id) && /gemini/i.test(`${m.id} ${m.label}`)
  && !/gemma|image|banana|tts|audio|speech|live|robotic|computer|embed|vision|veo|imagen|lyria/i.test(`${m.id} ${m.label}`);

// modelCandidates — newest stable Flash first, then other Flash, then Flash-Lite
export async function modelCandidates(apiKey, avoid = []) {
  const version = n => Number((n.match(/gemini-(\d+(?:\.\d+)?)/) || [])[1] || 0);
  const names = (await listModels(apiKey)).map(m => m.id)
    .filter(n => /^gemini-[\d.]+-flash/.test(n) && !/thinking|exp|\d{2}-\d{2}/.test(n) && !avoid.includes(n));
  names.sort((a, b) => (/lite/.test(a) - /lite/.test(b)) || (/preview/.test(a) - /preview/.test(b)) || (version(b) - version(a)));
  if (!names.length) throw new GeminiError('No usable Gemini Flash model found for this API key.');
  return names;
}

export async function pickModel(apiKey) {
  return (await modelCandidates(apiKey))[0];
}

async function generate(posts, apiKey, model, signal, read) {
  const path = `models/${model}:generateContent`;
  const req = buildRequest(posts, model, read);
  const thinking = req.generationConfig.thinkingConfig;
  const fallbacks = thinking?.thinkingLevel === 'minimal' ? [{ thinkingLevel: 'low' }, null] : thinking ? [null] : [];
  for (let i = 0; ; i++) {
    try {
      return { data: await call(path, apiKey, { method: 'POST', body: JSON.stringify(req), signal }), retried: i > 0 };
    } catch (e) {
      if (e.status !== 400 || i >= fallbacks.length || /api key|model name|model\b.*not found/i.test(e.message)) throw e;
      if (fallbacks[i]) req.generationConfig.thinkingConfig = fallbacks[i];
      else delete req.generationConfig.thinkingConfig;
    }
  }
}

const MAX_FAILS = 6;
export const LIMIT_COOLDOWN_MS = 15 * 60000;

// nextQuotaReset — free daily quotas reset at midnight Pacific time
export function nextQuotaReset(now = Date.now()) {
  const hourIn = t => Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', hourCycle: 'h23' }).format(t));
  let t = Math.ceil((now + 1) / 36e5) * 36e5;
  for (let i = 0; i < 26 && hourIn(t) !== 0; i++) t += 36e5;
  return t;
}

function quotaError(now = Date.now()) {
  const at = new Date(nextQuotaReset(now)).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const err = new GeminiError(`Gemini's free quota is used up for now. It usually comes back within a few minutes; if today's limit is used up, after ${at}. Retrying doesn't use up a run.`);
  err.status = 429;
  return err;
}

const switchable = e => e.status === 404 || e.status === 429 || e.status === 0 || e.status >= 500 || (e.status === 400 && /model/i.test(e.message));

// curate — a chosen model is used as is; Auto switches models, skipping retired and rate-limited ones
export async function curate(posts, { apiKey, model }, { signal, onRetry, prefer, avoid = [], onGone, limited = {}, onLimited, read = [] } = {}) {
  const fixed = isModelId(model);
  const now = Date.now();
  const resting = new Set(Object.keys(limited).filter(m => limited[m] > now));
  const usable = m => !avoid.includes(m) && !resting.has(m);
  let candidates = null;
  let usedModel = fixed ? model : isModelId(prefer) && usable(prefer) ? prefer : null;
  if (!usedModel) {
    candidates = (await modelCandidates(apiKey, avoid)).filter(usable);
    if (!candidates.length) throw quotaError();
    usedModel = candidates[0];
  }
  let result;
  let lastReal = null;
  let sawQuota = false;
  let fails = 0;
  const tried = new Set();
  const gone = new Set(avoid);
  while (!result) {
    tried.add(usedModel);
    try {
      result = await generate(posts, apiKey, usedModel, signal, read);
    } catch (e) {
      if (e.status === 404) {
        gone.add(usedModel);
        onGone?.(usedModel);
      } else {
        lastReal = e;
        fails += 1;
      }
      if (e.status === 429) {
        sawQuota = true;
        onLimited?.(usedModel);
      }
      if (fixed || signal?.aborted || !switchable(e)) throw e;
      const fail = () => (sawQuota ? quotaError() : lastReal || e);
      if (fails >= MAX_FAILS) throw fail();
      candidates ||= (await modelCandidates(apiKey, avoid).catch(() => [])).filter(usable);
      const next = candidates.find(n => !tried.has(n) && !gone.has(n));
      if (!next) throw fail();
      onRetry?.(`${usedModel}: ${e.detail || e.message} Trying ${next}.`);
      usedModel = next;
    }
  }
  const { data, retried } = result;
  const cand = data.candidates?.[0];
  const text = (cand?.content?.parts || []).filter(p => !p.thought).map(p => p.text || '').join('');
  if (!text) throw new GeminiError(`Gemini returned no answer (${cand?.finishReason || data.promptFeedback?.blockReason || 'unknown'}). Press Retry.`);
  let parsed;
  try { parsed = JSON.parse(text); } catch { throw new GeminiError('Gemini\'s answer was cut off or malformed. Press Retry.'); }
  const items = toDigestItems(parsed.groups, posts);
  return { items, model: usedModel, retried, unsorted: items.filter(i => i.unsorted).length };
}

const SKIP_LANGS = new Set(['en', 'ms', 'in', 'id', 'und', 'zxx', 'qme', 'qam', 'qht', 'qct', 'qst', 'art']);
const KEEP_ORIGINAL = /english|malay|melayu|indonesia|bahasa/i;

// needsTranslation — X gives a language code; Threads doesn't, so Gemini decides
export const needsTranslation = p => Boolean(p.text) && (p.platform !== 'x' || (p.lang && !SKIP_LANGS.has(p.lang)));

const TRANSLATE_SYSTEM = `Translate social media posts into natural English.
Input is JSON posts with id and text. Skip any post already in English or Malay (Bahasa Melayu, Indonesian, or mixed with English); do not list it.
For every other post return id, from (the source language's English name) and en (the full English translation, keeping line breaks, @handles, #hashtags and links). No other text.`;

const TRANSLATE_SCHEMA = {
  type: 'OBJECT',
  properties: { items: { type: 'ARRAY', items: { type: 'OBJECT', properties: { id: { type: 'STRING' }, from: { type: 'STRING' }, en: { type: 'STRING' } }, required: ['id', 'from', 'en'] } } },
  required: ['items'],
};

// translatePosts — Map of post id to { text, from }
export async function translatePosts(posts, apiKey, model, signal) {
  const list = posts.filter(needsTranslation);
  if (!list.length) return new Map();
  const byKey = new Map(list.map((p, i) => [`t${i + 1}`, p]));
  const generationConfig = { responseMimeType: 'application/json', responseSchema: TRANSLATE_SCHEMA, temperature: 0.1 };
  const thinking = thinkingConfig(model);
  if (thinking) generationConfig.thinkingConfig = thinking;
  const body = {
    systemInstruction: { parts: [{ text: TRANSLATE_SYSTEM }] },
    contents: [{ role: 'user', parts: [{ text: JSON.stringify([...byKey].map(([id, p]) => ({ id, text: clip(p.text, 2000) }))) }] }],
    generationConfig,
  };
  const data = await call(`models/${model}:generateContent`, apiKey, { method: 'POST', body: JSON.stringify(body), signal });
  const text = (data.candidates?.[0]?.content?.parts || []).filter(p => !p.thought).map(p => p.text || '').join('');
  const out = new Map();
  for (const it of JSON.parse(text || '{}').items || []) {
    const p = byKey.get(it.id);
    if (!p || !it.en?.trim() || it.en.trim() === p.text.trim() || KEEP_ORIGINAL.test(it.from || '')) continue;
    out.set(p.id, { text: it.en.trim(), from: it.from || '' });
  }
  return out;
}
