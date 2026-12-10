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

const ICONS = {
  reply: '<path d="M4.5 11.2c0-4 3.4-7 7.6-7h.3c4.1 0 7.1 3 7.1 6.9 0 4-3.2 7.1-7.4 7.1H9.9l-4.6 2.6v-3.4a6.8 6.8 0 0 1-.8-3.3z"/>',
  repost: '<path d="M4.5 8.5 7 6l2.5 2.5M7 6.5V15a2.5 2.5 0 0 0 2.5 2.5h5M19.5 15.5 17 18l-2.5-2.5M17 17.5V9a2.5 2.5 0 0 0-2.5-2.5h-5"/>',
  like: '<path d="M12 20s-7.8-4.6-7.8-10.2A4.5 4.5 0 0 1 12 7.3a4.5 4.5 0 0 1 7.8 2.5C19.8 15.4 12 20 12 20z"/>',
  views: '<path d="M5 20v-7M10 20V5M15 20v-10M20 20v-4"/>',
  bookmark: '<path d="M6.5 4h11v16l-5.5-3.8L6.5 20z"/>',
  share: '<path d="M12 4v11M7.5 8.5 12 4l4.5 4.5M4.5 14v5.5h15V14"/>',
  send: '<path d="M21 3.5 10.3 14M21 3.5l-6.8 17-3.9-6.5-6.8-3.9z"/>',
  comment: '<path d="M20.4 15.4A8.6 8.6 0 1 0 17 19l3.6 1-.2-4.6z"/>',
  more: '<circle cx="5.5" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="18.5" cy="12" r="1.4"/>',
  play: '<path d="M8 5.5v13l11-6.5z"/>',
  xlogo: '<path d="M17.8 3h3.1l-6.8 7.8 8 10.6h-6.3l-4.9-6.4-5.6 6.4H2.2l7.3-8.3L1.8 3h6.4l4.4 5.9zm-1.1 16.5h1.7L7.4 4.8H5.6z"/>',
};

function icon(name, cls = '') {
  const s = document.createElement('span');
  s.className = `ic ic-${name} ${cls}`;
  s.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;
  return s;
}

function badge() {
  const s = document.createElement('span');
  s.className = 'verified';
  s.title = 'Verified';
  s.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path class="vb" d="M12 1.8l2.4 1.8 3-.2 1 2.8 2.6 1.6-.7 2.9 1.3 2.7-2.2 2 -.1 3-2.9.8-1.6 2.5-2.8-1L12 22.2l-2-2.3-2.8 1-1.6-2.5-2.9-.8-.1-3-2.2-2 1.3-2.7-.7-2.9 2.6-1.6 1-2.8 3 .2z"/><path class="vc" d="M7.8 12.3l2.8 2.8 5.6-5.8"/></svg>';
  return s;
}

const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
const count = n => (n ? compact.format(n) : '');

function relTime(ms, platform) {
  if (!ms) return '';
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return `${Math.floor(s)}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  const d = new Date(ms);
  if (platform === 'threads' && s < 7 * 86400) return `${Math.floor(s / 86400)}d`;
  if (platform === 'threads') return d.toLocaleDateString(undefined, { month: '2-digit', day: '2-digit', year: '2-digit' });
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString('en-US', sameYear ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' });
}

function avatar(author, size) {
  const fallback = () => h('div', { class: 'avatar fallback', style: `width:${size}px;height:${size}px` }, (author.name || author.handle || '?').slice(0, 1).toUpperCase());
  if (!author.avatar) return fallback();
  const img = h('img', { class: 'avatar', src: author.avatar, width: size, height: size, alt: '', referrerpolicy: 'no-referrer', loading: 'lazy' });
  img.addEventListener('error', () => img.replaceWith(fallback()));
  return img;
}

const shortUrl = u => {
  const s = u.replace(/^https?:\/\/(www\.)?/, '');
  return s.length > 28 ? s.slice(0, 27) + '…' : s;
};

function richText(text) {
  const out = [];
  let last = 0;
  for (const m of text.matchAll(/(https?:\/\/[^\s]+)|(^|[^\w])(@[A-Za-z0-9_.]{1,30})|(#[\p{L}\p{N}_]+)/gu)) {
    const start = m.index + (m[2] ? m[2].length : 0);
    if (start > last) out.push(text.slice(last, start));
    if (m[1]) out.push(h('a', { class: 'lnk', href: m[1], target: '_blank', rel: 'noopener noreferrer' }, shortUrl(m[1])));
    else out.push(h('span', { class: 'lnk' }, m[3] || m[4]));
    last = m.index + m[0].length;
  }
  out.push(text.slice(last));
  return out;
}

function postText(text, cls, tail = null) {
  if (!text) return tail ? h('div', { class: cls }, tail) : null;
  const long = text.length > 300 || text.split('\n').length > 7;
  const body = h('div', { class: long ? `${cls} clamp` : cls }, ...richText(text), tail);
  if (!long) return body;
  const more = h('button', {
    class: 'show-more',
    onclick: () => { more.textContent = body.classList.toggle('clamp') ? 'Show more' : 'Show less'; },
  }, 'Show more');
  return [body, more];
}

const SPEEDS = [1, 1.5, 2];
let speed = (() => { try { return Number(localStorage.getItem('videoSpeed')) || 1; } catch { return 1; } })();

// speedButton — 1x / 1.5x / 2x, shared by every video and remembered
function speedButton(video) {
  const btn = h('button', { class: 'speed-btn', type: 'button', title: 'Playback speed' });
  const apply = () => { video.defaultPlaybackRate = speed; video.playbackRate = speed; btn.textContent = `${speed}×`; };
  apply();
  video.addEventListener('play', apply);
  const onSpeed = () => (btn.isConnected ? apply() : document.removeEventListener('videospeed', onSpeed));
  document.addEventListener('videospeed', onSpeed);
  btn.onclick = e => {
    e.stopPropagation();
    speed = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length] || 1;
    try { localStorage.setItem('videoSpeed', String(speed)); } catch {}
    document.dispatchEvent(new Event('videospeed'));
  };
  return btn;
}

function mediaGrid(media, cls) {
  const list = (media || []).map(m => (typeof m === 'string' ? { url: m, video: false } : m)).filter(m => m.url || m.src).slice(0, 4);
  if (!list.length) return null;
  return h('div', { class: `${cls} n${list.length}` }, ...list.map(m => {
    if (m.video && m.src) {
      const video = h('video', { src: m.src, poster: m.url, controls: true, playsinline: true, preload: 'none', loop: m.gif, muted: m.gif });
      const cell = h('div', { class: 'cell' }, video, m.gif ? null : speedButton(video));
      video.addEventListener('error', () => { if (m.url) cell.replaceChildren(h('img', { src: m.url, alt: '', referrerpolicy: 'no-referrer' }), h('div', { class: 'play' }, icon('play'))); else cell.remove(); });
      return cell;
    }
    const img = h('img', { src: m.url, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' });
    const cell = h('div', { class: 'cell' }, img, m.video ? h('div', { class: 'play' }, icon('play')) : null);
    img.addEventListener('error', () => cell.remove());
    return cell;
  }));
}

function stat(name, n, cls) {
  return h('span', { class: `stat ${cls}` }, icon(name), h('span', { class: 'num' }, count(n)));
}

// translatedText — English by default, original one tap away
function translatedText(p, cls, tail) {
  const tr = p.translation;
  if (!tr?.text) return postText(p.text, cls, tail);
  const wrap = h('div', { class: 'tr' });
  let showingOriginal = false;
  const toggle = h('button', { class: 'tr-toggle', onclick: () => { showingOriginal = !showingOriginal; draw(); } });
  const draw = () => {
    toggle.textContent = showingOriginal ? 'Show translation' : 'Show original';
    wrap.replaceChildren(...[postText(showingOriginal ? p.text : tr.text, cls, tail)].flat().filter(Boolean),
      h('div', { class: 'tr-note' }, `Translated from ${tr.from || 'another language'} · `, toggle));
  };
  draw();
  return wrap;
}

function articleCard(a) {
  return h('div', { class: 'x-article' },
    a.cover ? h('img', { class: 'x-article-cover', src: a.cover, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' }) : null,
    h('div', { class: 'x-article-body' },
      h('div', { class: 'x-article-label' }, icon('xlogo'), 'Article'),
      h('div', { class: 'x-article-title' }, a.title),
      a.preview ? h('div', { class: 'x-article-preview' }, a.preview) : null,
    ),
  );
}

function xQuote(q) {
  const media = !q.article && q.media?.[0];
  return h('div', { class: 'x-quote' },
    h('div', { class: 'x-head x-quote-head' },
      avatar(q.author, 20),
      h('span', { class: 'x-name' }, q.author.name || q.author.handle),
      q.author.verified ? badge() : null,
      h('span', { class: 'x-sub' }, `@${q.author.handle}`),
      q.createdAt ? h('span', { class: 'x-sub' }, `· ${relTime(q.createdAt, 'x')}`) : null,
    ),
    q.text ? h('div', { class: 'x-text clamp-4 x-quote-text' }, ...richText(q.text)) : null,
    q.article ? articleCard(q.article) : null,
    media ? h('img', { class: 'x-quote-media', src: media.url, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' }) : null,
  );
}

function threadChip(p) {
  return p.thread ? h('span', { class: 'thread-chip' }, `${p.thread.index}/${p.thread.total}`) : null;
}

function xCard(p) {
  const a = p.author;
  const q = p.quoted;
  return h('div', { class: 'x-post' },
    p.repostedBy ? h('div', { class: 'x-social' }, icon('repost'), h('span', {}, `${p.repostedBy} reposted`)) : null,
    h('div', { class: 'x-row' },
      h('div', { class: 'x-left' }, avatar(a, 40)),
      h('div', { class: 'x-main' },
        h('div', { class: 'x-head' },
          h('span', { class: 'x-name' }, a.name || a.handle),
          a.verified ? badge() : null,
          h('span', { class: 'x-sub' }, `@${a.handle}`),
          p.createdAt ? h('span', { class: 'x-sub' }, '·') : null,
          p.createdAt ? h('span', { class: 'x-sub' }, relTime(p.createdAt, 'x')) : null,
          icon('more', 'x-more'),
        ),
        translatedText(p, 'x-text', threadChip(p)),
        p.article ? h('div', { class: 'x-article-wrap' }, articleCard(p.article)) : mediaGrid(p.media, 'x-media'),
        q ? xQuote(q) : null,
        h('div', { class: 'x-actions' },
          stat('reply', p.metrics.replies, 'reply'),
          stat('repost', p.metrics.reposts, 'repost'),
          stat('like', p.metrics.likes, 'like'),
          stat('views', p.metrics.views, 'views'),
          h('span', { class: 'x-end' }, icon('bookmark'), icon('share')),
        ),
      ),
    ),
  );
}

function threadsCard(p) {
  const a = p.author;
  const q = p.quoted;
  return h('div', { class: 't-post' },
    p.repostedBy ? h('div', { class: 't-social' }, icon('repost'), h('span', {}, `${p.repostedBy} reposted`)) : null,
    h('div', { class: 't-row' },
      h('div', { class: 't-left' }, avatar(a, 36)),
      h('div', { class: 't-main' },
        h('div', { class: 't-head' },
          h('span', { class: 't-name' }, a.handle),
          a.verified ? badge() : null,
          p.createdAt ? h('span', { class: 't-time' }, relTime(p.createdAt, 'threads')) : null,
          icon('more', 't-more'),
        ),
        translatedText(p, 't-text', threadChip(p)),
        mediaGrid(p.media, 't-media'),
        q ? h('div', { class: 't-quote' },
          h('div', { class: 't-head' }, avatar(q.author, 24), h('span', { class: 't-name' }, q.author.handle), q.author.verified ? badge() : null),
          h('div', { class: 't-text clamp-4' }, ...richText(q.text)),
        ) : null,
        h('div', { class: 't-actions' },
          stat('like', p.metrics.likes, 'like'),
          stat('comment', p.metrics.replies, 'reply'),
          stat('repost', p.metrics.reposts, 'repost'),
          stat('send', p.metrics.quotes, 'share'),
        ),
      ),
    ),
  );
}

export function postCard(p) {
  return p.platform === 'x' ? xCard(p) : threadsCard(p);
}
