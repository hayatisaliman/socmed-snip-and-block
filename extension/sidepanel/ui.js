export const $ = id => document.getElementById(id);

export const send = msg => chrome.runtime.sendMessage(msg);

// call — message to the background worker; rejects with its error
export async function call(msg) {
  const r = await send(msg);
  if (r?.error) throw new Error(r.error);
  return r;
}

export const showError = e => alert(e.message);

export function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid);
  return el;
}

export const mmss = ms => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;

export const progressBar = (fraction, cls = 'progress') => h('div', { class: cls }, h('div', { style: `width:${Math.min(100, fraction * 100)}%` }));

// flash — confirms on the button itself, width held so nothing shifts
export function flash(btn, text, ms = 1500) {
  if (!btn.dataset.label) btn.dataset.label = btn.textContent;
  btn.style.minWidth = `${btn.offsetWidth}px`;
  btn.textContent = text;
  clearTimeout(btn.flashTimer);
  btn.flashTimer = setTimeout(() => { btn.textContent = btn.dataset.label; btn.style.minWidth = ''; }, ms);
}

export function copyButton(text) {
  const btn = h('button', { class: 'btn sm', onclick: async () => {
    await navigator.clipboard.writeText(text);
    flash(btn, 'Copied');
  } }, 'Copy');
  return btn;
}

export const commandBox = cmd => h('div', { class: 'cmd' }, h('code', {}, cmd), copyButton(cmd));
