(() => {
  const liveCopy = () => {
    let found = false;
    const mark = () => { found = true; };
    document.addEventListener('smb-relay-pong', mark);
    document.dispatchEvent(new CustomEvent('smb-relay-ping'));
    document.removeEventListener('smb-relay-pong', mark);
    return found;
  };
  if (liveCopy()) return;
  document.addEventListener('smb-relay-ping', () => { if (chrome.runtime?.id) document.dispatchEvent(new CustomEvent('smb-relay-pong')); });

  const isX = /(^|\.)(x|twitter)\.com$/.test(location.hostname);
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const queue = [];
  const notes = [];
  let role = null;
  let running = true;
  let scrolling = false;

  const send = msg => chrome.runtime.sendMessage(msg).catch(() => {});
  const forward = body => send({ type: 'relay:payload', body });
  const tellHook = cmd => window.postMessage({ __smb: 'cmd', cmd }, location.origin);

  window.addEventListener('message', e => {
    if (e.source !== window) return;
    const d = e.data;
    if (d?.__smb === 'payload') {
      if (role === 'crawler') forward(d.body);
      else if (role === null) queue.push(d.body);
    } else if (role === 'crawler' && d?.__smb === 'need-visible') {
      send({ type: 'relay:need-visible', reason: d.reason });
    } else if (d?.__smb === 'note') {
      if (role === 'crawler') send({ type: 'relay:note', text: d.text });
      else if (role === null) notes.push(d.text);
    } else if (role === 'crawler' && d?.__smb === 'alive') {
      send({ type: 'relay:alive' });
    } else if (role === 'crawler' && d?.__smb === 'resumed') {
      scrolling = false;
      running = false;
      send({ type: 'relay:resumed' });
    } else if (role === 'crawler' && d?.__smb === 'done') {
      send({ type: 'relay:done' });
    }
  });

  chrome.runtime.onMessage.addListener(m => {
    if (m?.type === 'crawler:stop') {
      running = false;
      tellHook('stop');
    }
    if (m?.type === 'crawler:scroll') scrollLoop();
  });

  send({ type: 'relay:hello' }).then(r => {
    role = r?.role || 'none';
    if (role !== 'crawler') {
      queue.length = 0;
      notes.length = 0;
      watchUnblock();
      return;
    }
    queue.splice(0).forEach(forward);
    notes.splice(0).forEach(text => send({ type: 'relay:note', text }));
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
    else start();
  });

  let shade = null;
  let shadeTick = null;
  let expiryTimer = null;

  const mmss = ms => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;
  const clock = t => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

  function watchUnblock() {
    syncShade();
    chrome.storage.onChanged.addListener((changes, area) => { if (area === 'local' && changes.unblock) syncShade(); });
    let href = location.href;
    const urlWatch = setInterval(() => {
      if (!chrome.runtime?.id) { clearInterval(urlWatch); return; }
      if (location.href !== href) { href = location.href; syncShade(); }
    }, 1000);
  }

  async function syncShade() {
    const st = await send({ type: 'unblock:state', url: location.href });
    if (!st?.status) return;
    clearTimeout(expiryTimer);
    if (!st.cover) {
      hideShade();
      if (st.status === 'running') expiryTimer = setTimeout(syncShade, st.leftMs + 500);
    } else {
      showShade(st);
    }
  }

  // showShade — covers the page while the 15-minute window is paused or used up
  function showShade(st) {
    if (!shade) {
      const host = document.createElement('div');
      host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483647';
      const root = host.attachShadow({ mode: 'closed' });
      root.innerHTML = `<style>
        .wrap { position: fixed; inset: 0; display: grid; place-items: center; background: rgba(10, 10, 12, .82); backdrop-filter: blur(14px); font: 15px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; color: #ececf1; }
        .box { text-align: center; max-width: 320px; padding: 24px; }
        h1 { font-size: 22px; margin: 0 0 6px; }
        p { margin: 0 0 18px; color: #b4b4be; }
        button { font: 600 15px -apple-system, system-ui, sans-serif; padding: 10px 26px; border-radius: 999px; border: 0; background: #3b82f6; color: #fff; cursor: pointer; }
      </style><div class="wrap"><div class="box"><h1></h1><p></p><button>Resume</button></div></div>`;
      shade = { host, title: root.querySelector('h1'), text: root.querySelector('p'), btn: root.querySelector('button') };
      shade.btn.onclick = () => send({ type: 'unblock:toggle' });
    }
    const paused = st.status === 'paused';
    shade.title.textContent = paused ? 'Paused' : 'Time\'s up';
    shade.text.textContent = paused
      ? `${mmss(st.leftMs)} of your 15 minutes left.`
      : st.until ? `X and Threads are blocked again. Your next 15 minutes start at ${clock(st.until)}.` : 'X and Threads are blocked.';
    shade.btn.hidden = !paused;
    const cover = () => {
      if (!chrome.runtime?.id) { hideShade(); return; }
      if (!shade.host.isConnected) document.documentElement.append(shade.host);
      document.documentElement.style.setProperty('overflow', 'hidden', 'important');
      for (const m of document.querySelectorAll('video, audio')) if (!m.paused) m.pause();
    };
    cover();
    clearInterval(shadeTick);
    shadeTick = setInterval(cover, 1000);
  }

  function hideShade() {
    clearInterval(shadeTick);
    shadeTick = null;
    if (!shade?.host.isConnected) return;
    shade.host.remove();
    document.documentElement.style.removeProperty('overflow');
  }

  function start() {
    if (isX) selectForYou();
    else sendEmbedded();
    tellHook('paginate');
  }

  // sendEmbedded — Threads ships the first posts inside JSON script tags
  function sendEmbedded() {
    for (const s of document.querySelectorAll('script[type="application/json"]')) {
      const t = s.textContent;
      if (t && t.includes('"taken_at"')) forward(t);
    }
  }

  async function selectForYou() {
    for (let i = 0; i < 10 && running; i++) {
      const tab = document.querySelector('[data-testid="primaryColumn"] [role="tablist"] [role="tab"]');
      if (tab) {
        const selected = tab.getAttribute('aria-selected') === 'true';
        if (!selected) tab.click();
        send({ type: 'relay:note', text: selected ? 'For You tab already selected' : 'switched to For You tab' });
        return;
      }
      await sleep(500);
    }
    send({ type: 'relay:note', text: 'For You tab not found, using the feed as loaded' });
  }

  // scrollLoop — fallback when direct page loading is refused; needs a visible window
  async function scrollLoop() {
    if (scrolling) return;
    scrolling = true;
    await sleep(1500);
    for (let step = 1; running && step < 400; step++) {
      window.scrollBy({ top: 500 + Math.random() * 700, behavior: 'smooth' });
      await sleep(1200 + Math.random() * 1600);
      if (step % 9 === 0) await sleep(2500 + Math.random() * 3000);
      if (step % 15 === 0) window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'smooth' });
    }
  }
})();
