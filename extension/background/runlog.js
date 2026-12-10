let chain = Promise.resolve();

// note — appends a line to the Last run details report
export function note(text) {
  const at = Date.now();
  chain = chain.then(async () => {
    const { lastRun } = await chrome.storage.local.get('lastRun');
    const log = lastRun || { startedAt: at, lines: [] };
    log.lines.push(`+${((at - log.startedAt) / 1000).toFixed(1)}s ${text}`);
    await chrome.storage.local.set({ lastRun: log });
  }).catch(() => {});
  return chain;
}

export async function startRunLog(settings) {
  const { version } = chrome.runtime.getManifest();
  const browser = navigator.userAgent.match(/(Chrome|Brave)\/[\d.]+/)?.[0] || '';
  await chrome.storage.local.set({ lastRun: { startedAt: Date.now(), lines: [] } });
  note(`Socmed Snip & Block ${version}, ${browser}; read ${settings.postsPerPlatform}/site, model ${settings.model}`);
}
