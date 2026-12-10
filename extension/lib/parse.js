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

function unwrapTweet(r) {
  if (r?.__typename === 'TweetWithVisibilityResults') r = r.tweet;
  return r?.legacy && r.rest_id ? r : null;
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
  const L = t.legacy;
  const note = t.note_tweet?.note_tweet_results?.result;
  let text = note?.text ?? L.full_text ?? '';
  for (const u of [...(note?.entity_set?.urls || []), ...(L.entities?.urls || [])]) {
    if (u.url && u.expanded_url) text = text.split(u.url).join(u.expanded_url);
  }
  const media = L.extended_entities?.media || L.entities?.media || [];
  for (const m of media) if (m.url) text = text.split(m.url).join('');
  return {
    text: decode(text).trim(),
    media: media.filter(m => m.media_url_https).slice(0, 4).map(m => {
      const video = m.type === 'video' || m.type === 'animated_gif';
      return { url: m.media_url_https, video, src: video ? xVideoSrc(m) : null, gif: m.type === 'animated_gif' };
    }),
  };
}

function xVideoSrc(m) {
  const mp4 = (m.video_info?.variants || []).filter(v => v.content_type === 'video/mp4' && v.url);
  if (!mp4.length) return null;
  mp4.sort((a, b) => (a.bitrate || 0) - (b.bitrate || 0));
  return (mp4.filter(v => (v.bitrate || 0) <= 2200000).pop() || mp4[0]).url;
}

function normalizeTweet(raw) {
  let t = unwrapTweet(raw);
  if (!t) return null;
  let repostedBy = null;
  const rt = unwrapTweet(t.legacy.retweeted_status_result?.result);
  if (rt) {
    repostedBy = xUser(t).handle;
    t = rt;
  }
  const L = t.legacy;
  const author = xUser(t);
  const { text, media } = xText(t);
  const q = unwrapTweet(t.quoted_status_result?.result);
  return {
    id: `x:${t.rest_id}`,
    platform: 'x',
    url: `https://x.com/${author.handle || 'i'}/status/${t.rest_id}`,
    author,
    text,
    media,
    createdAt: Date.parse(L.created_at) || null,
    metrics: {
      likes: L.favorite_count || 0,
      reposts: L.retweet_count || 0,
      replies: L.reply_count || 0,
      quotes: L.quote_count || 0,
      views: Number(t.views?.count) || 0,
    },
    repostedBy,
    quoted: q ? { author: xUser(q), text: xText(q).text } : null,
  };
}

// parseThreads — GraphQL responses and SSR JSON scripts
export function parseThreads(body) {
  const posts = new Map();
  for (const root of jsonChunks(body)) {
    walk(root, (o, key) => {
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
      out.push({ url: img, video: Boolean(vid), src: vid });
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
  };
}
