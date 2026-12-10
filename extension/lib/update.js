const REPO = 'hayatisaliman/socmed-snip-and-block';
export const REMOTE_MANIFEST = `https://raw.githubusercontent.com/${REPO}/main/extension/manifest.json`;
export const UPDATE_CMD = `curl -fsSL https://raw.githubusercontent.com/${REPO}/main/helper/update.sh | bash`;
export const UPDATE_EVERY_MS = 24 * 3600000;

export function isNewer(latest, current) {
  const a = String(latest || '').split('.').map(Number);
  const b = String(current || '').split('.').map(Number);
  if (a.some(Number.isNaN) || b.some(Number.isNaN)) return false;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] || 0) - (b[i] || 0);
    if (d) return d > 0;
  }
  return false;
}
