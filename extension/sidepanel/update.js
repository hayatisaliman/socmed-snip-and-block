import { UPDATE_CMD, isNewer } from '../lib/update.js';
import { $, h, send, flash, commandBox } from './ui.js';

const RELOAD_POLL_MS = 3000;

let stepsOpen = false;
let reloadPoll = null;

function updateSteps() {
  return h('div', { class: 'stack' },
    h('ol', {},
      h('li', {}, 'Open the Terminal app (press ⌘ + Space, type Terminal, press Enter).'),
      h('li', {}, 'Paste the command (⌘ + V) and press Enter.'),
      h('li', {}, 'When it says Done, the extension restarts by itself. Click its icon to open the side panel again.'),
    ),
    commandBox(UPDATE_CMD),
  );
}

// renderUpdate — banner when GitHub has a newer version; Update now copies the Terminal command
export async function renderUpdate() {
  const { update } = await chrome.storage.local.get('update');
  const current = chrome.runtime.getManifest().version;
  const box = $('update');
  box.hidden = !isNewer(update?.latest, current);
  if (box.hidden) return;
  box.replaceChildren(
    h('div', { class: 'line' },
      h('span', { class: 'grow' }, `Update available: ${update.latest} (you have ${current})`),
      stepsOpen ? null : h('button', { class: 'btn sm primary', onclick: startUpdate }, 'Update now'),
    ),
    ...(stepsOpen ? [updateSteps()] : []),
  );
}

// startUpdate — copies the command, then polls so the worker reloads once the files change on disk
async function startUpdate() {
  await navigator.clipboard.writeText(UPDATE_CMD).catch(() => {});
  stepsOpen = true;
  await renderUpdate();
  flash($('update').querySelector('.cmd .btn'), 'Copied');
  clearInterval(reloadPoll);
  reloadPoll = setInterval(() => send({ type: 'update:reload' }).catch(() => {}), RELOAD_POLL_MS);
}
