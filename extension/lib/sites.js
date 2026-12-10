export const FEED_DOMAINS = ['x.com', 'twitter.com', 'threads.com', 'threads.net'];

export const FEED_HOME = ['^https://(www\\.)?(x|twitter)\\.com/(home)?/?([?#].*)?$', '^https://(www\\.)?threads\\.(com|net)/?(for_you|following)?/?([?#].*)?$'];
export const isFeedHome = url => FEED_HOME.some(r => new RegExp(r).test(url));
export const MEDIA_CDNS = ['fbcdn.net', 'cdninstagram.com'];

export const VIEWER_ALLOW = [
  '^https://(www\\.)?(x|twitter)\\.com/(i/flow/login|login|[A-Za-z0-9_]+/status/[0-9]+)',
  '^https://(www\\.)?threads\\.(com|net)/(login|@[^/?#]+/post/[A-Za-z0-9_-]+)',
];

const DOMAIN_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;

export function normalizeDomain(input) {
  let s = String(input || '').trim().toLowerCase();
  s = s.replace(/^[a-z]+:\/\//, '').split(/[/?#]/)[0].split(':')[0].replace(/^www\./, '').replace(/\.$/, '');
  return DOMAIN_RE.test(s) ? s : null;
}

export function hostMatches(host, domain) {
  return host === domain || host.endsWith('.' + domain);
}

export function hostOf(url) {
  try { return new URL(url).hostname.toLowerCase(); } catch { return ''; }
}

export function isFeedHost(host) {
  return FEED_DOMAINS.some(d => hostMatches(host, d));
}

export function isViewerAllowed(url) {
  return VIEWER_ALLOW.some(r => new RegExp(r).test(url));
}

export function siteForHost(host, sites) {
  if (!host) return null;
  return sites.find(s => hostMatches(host, s.domain) && !s.exceptions.some(e => hostMatches(host, e))) || null;
}
