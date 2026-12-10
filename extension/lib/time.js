export const RESET_HOUR = 3;

const pad = n => String(n).padStart(2, '0');

export function dayKey(now = Date.now()) {
  const d = new Date(now);
  if (d.getHours() < RESET_HOUR) d.setDate(d.getDate() - 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function nextReset(now = Date.now()) {
  const d = new Date(now);
  d.setHours(RESET_HOUR, 0, 0, 0);
  if (d.getTime() <= now) d.setDate(d.getDate() + 1);
  return d.getTime();
}

export function fmtDuration(seconds) {
  const m = Math.max(0, Math.round(seconds / 60));
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (!h) return `${r}m`;
  return r ? `${h}h ${r}m` : `${h}h`;
}

export function timeAgo(ms, now = Date.now()) {
  if (!ms) return '';
  const s = Math.max(0, (now - ms) / 1000);
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

export function fmtHour(ms) {
  return new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', hour12: true });
}

export function fmtClock(ms) {
  return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

// usageTitle — toolbar icon hover text
export function usageTitle(site, used = 0, name = 'Socmed Snip & Block') {
  if (!site) return name;
  const limit = site.limitMinutes * 60;
  const filled = limit ? Math.min(12, Math.round((used / limit) * 12)) : 12;
  const bar = `[${'▓'.repeat(filled)}${'░'.repeat(12 - filled)}]`;
  const label = site.domain.slice(0, site.domain.lastIndexOf('.'));
  return [name, label.charAt(0).toUpperCase() + label.slice(1), `${fmtDuration(Math.min(used, limit))} / ${fmtDuration(limit)}`, bar].join('\n');
}
