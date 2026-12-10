export const HASH_W = 9;
export const HASH_H = 8;
const MAX_DISTANCE = 5;

// dHash — 64-bit difference hash from 9x8 grayscale values, as 16 hex chars
export function dHash(gray) {
  let hex = '';
  for (let y = 0; y < HASH_H; y++) {
    let byte = 0;
    for (let x = 0; x < 8; x++) byte = (byte << 1) | (gray[y * HASH_W + x] > gray[y * HASH_W + x + 1] ? 1 : 0);
    hex += byte.toString(16).padStart(2, '0');
  }
  return hex;
}

const popcount = n => { let c = 0; while (n) { c += n & 1; n >>= 1; } return c; };

export function hamming(a, b) {
  let d = 0;
  for (let i = 0; i < 16; i += 2) d += popcount(parseInt(a.slice(i, i + 2), 16) ^ parseInt(b.slice(i, i + 2), 16));
  return d;
}

// usableHash — near-blank images hash alike, so they never count as repeats
export function usableHash(h) {
  if (typeof h !== 'string' || h.length !== 16) return false;
  const bits = hamming(h, '0000000000000000');
  return bits >= 6 && bits <= 58;
}

export const sameImage = (a, b) => hamming(a, b) <= MAX_DISTANCE;

// hashUrl — a small copy of the post's first image or video frame
export function hashUrl(post) {
  const m = post.media?.[0];
  const url = m?.thumb || m?.url;
  if (!url) return null;
  return /pbs\.twimg\.com\/(media|ext_tw_video_thumb|amplify_video_thumb|tweet_video_thumb)\//.test(url) ? `${url.split('?')[0]}?name=small` : url;
}
