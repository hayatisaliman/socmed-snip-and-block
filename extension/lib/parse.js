export function parsePayload(platform, body) {
  return platform === 'x' ? parseX(body) : parseThreads(body);
}

export function jsonChunks(text) {
  const s = String(text || '').replace(/^\s*for\s*\(;;\);/, '');
  try { return [JSON.parse(s)]; } catch {}
  const out = [];
  for (const line of s.split('\n')) {
    const t = line.trim();
    if (!t) continue;
    try { out.push(JSON.parse(t)); } catch {}
  }
  return out;
}

function walk(node, fn, key = '') {
  if (!node || typeof node !== 'object') return;
  if (fn(node, key) === false) return;
  if (Array.isArray(node)) {
    for (const v of node) walk(v, fn, key);
    return;
  }
  for (const k in node) walk(node[k], fn, k);
}

const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" };
const decode = s => s.replace(/&(amp|lt|gt|quot|#39);/g, m => ENTITIES[m]);

// parseX — HomeTimeline GraphQL
export function parseX(body) {
  const posts = new Map();
  for (const root of jsonChunks(body)) {
    walk(root, o => {
      if (Array.isArray(o.items) && o.items.some(i => i?.item?.itemContent?.tweet_results)) {
        const chain = o.items.map(i => i?.item?.itemContent).filter(c => c?.tweet_results && !c.promotedMetadata)
          .map(c => normalizeTweet(c.tweet_results.result)).filter(Boolean);
        markThread(chain);
        for (const p of chain) posts.set(p.id, p);
        return false;
      }
      if (!o.tweet_results) return;
      if (!o.promotedMetadata) {
        const p = normalizeTweet(o.tweet_results.result);
        if (p) posts.set(p.id, p);
      }
      return false;
    });
  }
  return [...posts.values()];
}

// markThread — self-thread position, e.g. 1/7
function markThread(chain) {
  if (chain.length < 2 || chain.some(p => p.thread || p.repostedBy || p.author.handle !== chain[0].author.handle)) return;
  chain.forEach((p, i) => { p.thread = { index: i + 1, total: chain.length }; });
}

function unwrapTweet(r) {
  if (r?.__typename === 'TweetWithVisibilityResults') r = r.tweet;
  return r?.rest_id && (r.legacy || r.details) ? r : null;
}

const xQuotedRaw = t => t.quoted_status_result?.result || t.quoted_tweet_results?.result || t.legacy?.quoted_status_result?.result;
const xRetweetRaw = t => t.legacy?.retweeted_status_result?.result || t.legacy?.retweeted_status_results?.result || t.retweeted_status_results?.result;

function xCreatedAt(t) {
  const ms = Number(t.details?.created_at_ms ?? t.created_at_ms);
  return ms || Date.parse(t.legacy?.created_at ?? t.details?.created_at ?? t.created_at) || null;
}

function xCount(t, key) {
  return Number(t.legacy?.[key] ?? t.counts?.[key] ?? t.details?.[key] ?? t.details?.counts?.[key]) || 0;
}

function xImage(node) {
  let found = null;
  const visit = n => {
    if (found || !n || typeof n !== 'object') return;
    found = n.original_img_url || n.media_url_https || null;
    if (!found) for (const k in n) visit(n[k]);
  };
  visit(node);
  return found;
}

// xArticle — X Article title, preview and cover
function xArticle(t) {
  const a = t.article?.article_results?.result;
  if (!a?.title) return null;
  return { title: a.title, preview: a.preview_text || '', cover: xImage(a.cover_media || a.cover_media_results || a) };
}

function xUser(t) {
  const u = t.core?.user_results?.result;
  return {
    handle: u?.core?.screen_name ?? u?.legacy?.screen_name ?? '',
    name: u?.core?.name ?? u?.legacy?.name ?? '',
    avatar: (u?.avatar?.image_url ?? u?.legacy?.profile_image_url_https ?? '').replace('_normal.', '_bigger.'),
    verified: Boolean(u?.is_blue_verified || u?.verification?.verified || u?.legacy?.verified),
  };
}

function xText(t) {
  const L = t.legacy || {};
  const note = t.note_tweet?.note_tweet_results?.result;
  let text = note?.text ?? t.details?.full_text ?? L.full_text ?? '';
  for (const u of [...(note?.entity_set?.urls || []), ...(L.entities?.urls || [])]) {
    if (u.url && u.expanded_url) text = text.split(u.url).join(u.expanded_url);
  }
  const legacyMedia = L.extended_entities?.media || L.entities?.media || [];
  for (const m of legacyMedia) if (m.url) text = text.split(m.url).join('');
  const media = legacyMedia.some(m => m.media_url_https) ? legacyMedia.filter(m => m.media_url_https).slice(0, 4).map(xLegacyMedia) : xFoundMedia(t);
  for (const m of media) if (m.tco) text = text.split(m.tco).join('');
  return { text: decode(text).trim(), media: media.map(({ tco, ...m }) => m) };
}

function xLegacyMedia(m) {
  const video = m.type === 'video' || m.type === 'animated_gif';
  return { url: m.media_url_https, video, src: video ? xVideoSrc(m.video_info?.variants) : null, gif: m.type === 'animated_gif' };
}

// xFoundMedia — media wherever X puts it now, outside quoted, reposted and user objects
function xFoundMedia(t) {
  const out = [];
  const seen = new Set();
  const skip = new Set(['quoted_status_result', 'quoted_tweet_results', 'retweeted_status_result', 'retweeted_status_results', 'core', 'user_results', 'card', 'article', 'author_community_relationship']);
  const visit = (node, key) => {
    if (!node || typeof node !== 'object' || out.length >= 4 || skip.has(key)) return;
    const info = node.media_info || node;
    const img = node.media_url_https || info.original_img_url || info.preview_image?.original_img_url || null;
    if (img && !seen.has(img)) {
      seen.add(img);
      const kind = String(node.type || info.__typename || '').toLowerCase();
      const video = /video|gif/.test(kind);
      out.push({ url: img, video, src: video ? xVideoSrc(node.video_info?.variants || info.variants) : null, gif: /gif/.test(kind), tco: node.url || null });
      return;
    }
    for (const k in node) visit(node[k], k);
  };
  visit(t, '');
  return out;
}

function xVideoSrc(variants) {
  const mp4 = (variants || []).filter(v => v.content_type === 'video/mp4' && v.url);
  if (!mp4.length) return null;
  const rate = v => v.bitrate || v.bit_rate || 0;
  mp4.sort((a, b) => rate(a) - rate(b));
  return (mp4.filter(v => rate(v) <= 2200000).pop() || mp4[0]).url;
}

// mediaKeyPaths — where "media" keys sit in the first tweet, for the run log
export function mediaKeyPaths(body) {
  const paths = new Set();
  for (const root of jsonChunks(body)) {
    let tweet = null;
    walk(root, o => { if (!tweet && o.tweet_results?.result) { tweet = o.tweet_results.result; return false; } });
    const visit = (node, path, depth) => {
      if (!node || typeof node !== 'object' || depth > 7 || paths.size > 12) return;
      for (const k in node) {
        if (/quoted|retweeted|user_results/.test(k)) continue;
        const p = Array.isArray(node) ? path : path ? `${path}.${k}` : k;
        if (/media|img|photo|video/i.test(k)) paths.add(p);
        visit(node[k], p, depth + 1);
      }
    };
    if (tweet) { visit(tweet, '', 0); break; }
  }
  return [...paths];
}

function normalizeTweet(raw) {
  let t = unwrapTweet(raw);
  if (!t) return null;
  let repostedBy = null;
  const rt = unwrapTweet(xRetweetRaw(t));
  if (rt) {
    repostedBy = xUser(t).handle;
    t = rt;
  }
  const author = xUser(t);
  const { text, media } = xText(t);
  const q = unwrapTweet(xQuotedRaw(t));
  const qBody = q ? xText(q) : null;
  return {
    id: `x:${t.rest_id}`,
    platform: 'x',
    url: `https://x.com/${author.handle || 'i'}/status/${t.rest_id}`,
    author,
    text,
    media,
    createdAt: xCreatedAt(t),
    lang: t.legacy?.lang || t.details?.lang || null,
    metrics: {
      likes: xCount(t, 'favorite_count'),
      reposts: xCount(t, 'retweet_count'),
      replies: xCount(t, 'reply_count'),
      quotes: xCount(t, 'quote_count'),
      views: Number(t.views?.count) || 0,
    },
    repostedBy,
    article: xArticle(t),
    quoted: q ? {
      author: xUser(q),
      text: qBody.text,
      media: qBody.media.slice(0, 1),
      createdAt: xCreatedAt(q),
      article: xArticle(q),
      url: `https://x.com/${xUser(q).handle || 'i'}/status/${q.rest_id}`,
    } : null,
  };
}

// parseThreads — GraphQL responses and SSR JSON scripts
export function parseThreads(body) {
  const posts = new Map();
  for (const root of jsonChunks(body)) {
    walk(root, (o, key) => {
      if (Array.isArray(o.thread_items)) {
        const chain = o.thread_items.map(i => i?.post).filter(p => isThreadsPost(p) && !p.ad_id && !p.is_ad)
          .map(normalizeThread).filter(Boolean);
        markThread(chain);
        for (const p of chain) posts.set(p.id, p);
        return false;
      }
      if (!isThreadsPost(o)) return;
      if (key !== 'quoted_post' && !o.ad_id && !o.is_ad) {
        const p = normalizeThread(o);
        if (p) posts.set(p.id, p);
      }
      return false;
    });
  }
  return [...posts.values()];
}

function isThreadsPost(o) {
  return o && typeof o.code === 'string' && typeof o.taken_at === 'number'
    && typeof o.user?.username === 'string' && ('caption' in o || 'text_post_app_info' in o);
}

function threadsText(o) {
  const frags = o.text_post_app_info?.text_fragments?.fragments || [];
  return (o.caption?.text || frags.map(f => f.plaintext || '').join('') || '').trim();
}

// threadsMedia — searches the whole post, since Instagram cross-posts keep media outside image_versions2
function threadsMedia(o) {
  const out = [];
  const seen = new Set();
  const skip = new Set(['user', 'quoted_post', 'reposted_post', 'caption', 'profile_pic_url', 'hd_profile_pic_versions']);
  const visit = (node, key) => {
    if (!node || typeof node !== 'object' || out.length >= 4 || skip.has(key)) return;
    const img = node.image_versions2?.candidates?.[0]?.url || null;
    const vid = node.video_versions?.[0]?.url || null;
    if ((img || vid) && !node.carousel_media?.length && !seen.has(img || vid)) {
      seen.add(img || vid);
      const small = node.image_versions2?.candidates?.at(-1)?.url;
      out.push({ url: img, video: Boolean(vid), src: vid, ...(small && small !== img ? { thumb: small } : {}) });
    }
    for (const k in node) if (k !== 'image_versions2' && k !== 'video_versions') visit(node[k], k);
  };
  visit(o, '');
  return out;
}

function threadsAuthor(u) {
  return { handle: u.username, name: u.full_name || '', avatar: u.profile_pic_url || '', verified: Boolean(u.is_verified) };
}

function normalizeThread(o) {
  let repostedBy = null;
  const rp = o.text_post_app_info?.share_info?.reposted_post;
  if (isThreadsPost(rp)) {
    repostedBy = o.user.username;
    o = rp;
  }
  const info = o.text_post_app_info || {};
  const qp = info.share_info?.quoted_post;
  const self = info.self_thread_info;
  return {
    id: `threads:${o.code}`,
    platform: 'threads',
    url: `https://www.threads.com/@${o.user.username}/post/${o.code}`,
    author: threadsAuthor(o.user),
    text: threadsText(o),
    media: threadsMedia(o),
    createdAt: o.taken_at * 1000,
    metrics: {
      likes: o.like_count || 0,
      reposts: info.repost_count ?? o.repost_count ?? 0,
      replies: info.direct_reply_count ?? 0,
      quotes: info.quote_count ?? 0,
      views: 0,
    },
    repostedBy,
    quoted: isThreadsPost(qp) ? { author: threadsAuthor(qp.user), text: threadsText(qp) } : null,
    thread: self?.self_thread_length > 1 ? { index: self.post_position_in_self_thread || 1, total: self.self_thread_length } : null,
  };
}

// contentKey — same text, or the same media when there's little text, counts as the same post across ids
export function contentKey(p) {
  const text = String(p.text || '').toLowerCase().replace(/https?:\/\/\S+/g, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  if (text.length >= 30) return `k:${p.platform}:${text.slice(0, 160)}`;
  const media = p.media?.[0]?.url;
  return media ? `k:${p.platform}:m:${String(media).replace(/[?#].*$/, '')}` : null;
}
