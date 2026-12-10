import { fmtClock } from '../lib/time.js';
import { QUIZ_LENGTH, makeQuestion } from '../lib/quiz.js';
import { $, h, call, progressBar, commandBox } from './ui.js';

const INSTALL_CMD = 'bash helper/install.sh';
const UNINSTALL_CMD = 'bash "/Library/Application Support/SocmedBlocker/uninstall.sh"';
const INSTALL_TEXT = {
  missing: 'Without it, turning off the extension removes all blocks. To install it, open Terminal in the Socmed Snip & Block folder (the one with README.md) and run:',
  outdated: 'Your Device Lock needs an update to keep sites blocked when the extension is off. Open Terminal in the Socmed Snip & Block folder (the one with README.md) and run the installer once more:',
};

let quiz = null;

const tools = (...kids) => $('lock-tools').replaceChildren(...kids);

function installSteps(text) {
  return h('div', { class: 'stack' },
    h('p', { class: 'hint' }, text),
    commandBox(INSTALL_CMD),
    h('p', { class: 'hint' }, 'It asks for your Mac password. Restart the browser afterwards, then press Check again.'),
  );
}

const uninstallRow = () => h('div', { class: 'list' }, h('div', { class: 'line' },
  h('span', { class: 'line-label grow' }, 'Remove the Device Lock from this Mac'),
  h('button', { class: 'btn sm danger', onclick: startQuiz }, 'Uninstall'),
));

const helperLabel = helper => (helper === 'ok' ? 'Connected' : helper === 'missing' ? 'Not installed' : 'Checking…');

export async function renderHelper() {
  const { helper, helperUninstall } = await chrome.storage.session.get(['helper', 'helperUninstall']);
  $('helper').replaceChildren(h('span', { class: helper === 'ok' ? 'pill ok' : 'pill' }, helperLabel(helper)));
  if (quiz) return;
  if (helper === 'missing') tools(installSteps(INSTALL_TEXT.missing));
  else if (helper === 'ok' && !helperUninstall) tools(installSteps(INSTALL_TEXT.outdated));
  else if (helper === 'ok') tools(uninstallRow());
  else tools();
}

async function checkHelper() {
  $('helper-check').disabled = true;
  await call({ type: 'helper:check' }).catch(() => {});
  $('helper-check').disabled = false;
  renderHelper();
}

// startQuiz — QUIZ_LENGTH questions before the uninstall command shows; closing the panel starts over
function startQuiz() {
  quiz = { done: 0, q: makeQuestion() };
  renderQuiz();
}

function stopQuiz() {
  quiz = null;
  renderHelper();
}

function renderQuiz() {
  const input = h('input', { type: 'text', inputmode: 'numeric', autocomplete: 'off', class: 'quiz-input', 'aria-label': 'Answer' });
  const next = h('button', { class: 'btn primary', type: 'submit' }, 'Next');
  const form = h('form', { class: 'quiz-q' }, h('span', { class: 'quiz-expr' }, `${quiz.q.text} =`), input, next);
  form.onsubmit = e => {
    e.preventDefault();
    const value = input.value.trim().replace(/^−/, '-');
    if (value !== '' && Number(value) === quiz.q.answer) {
      quiz.done += 1;
      if (quiz.done >= QUIZ_LENGTH) return renderUninstall();
      quiz.q = makeQuestion();
      return renderQuiz();
    }
    input.classList.add('wrong');
    next.textContent = 'Try again';
    input.select();
  };
  tools(h('div', { class: 'quiz' },
    h('p', { class: 'hint' }, `Answer ${QUIZ_LENGTH} math questions to get the uninstall command.`),
    h('div', { class: 'quiz-top' },
      h('span', { class: 'note' }, `Question ${quiz.done + 1} of ${QUIZ_LENGTH}`),
      h('button', { class: 'btn text', type: 'button', onclick: stopQuiz }, 'Cancel'),
    ),
    progressBar(quiz.done / QUIZ_LENGTH),
    form,
  ));
  input.focus();
}

async function renderUninstall() {
  const done = h('div', { class: 'btn-row' }, h('button', { class: 'btn sm', onclick: stopQuiz }, 'Done'));
  tools(h('p', { class: 'hint' }, 'Getting your code…'));
  let r;
  try {
    r = await call({ type: 'helper:code' });
  } catch (e) {
    if (quiz) tools(h('div', { class: 'stack' }, h('p', { class: 'hint' }, e.message), done));
    return;
  }
  if (!quiz) return;
  tools(h('div', { class: 'stack' },
    h('p', { class: 'hint' }, 'Run this in Terminal. It asks for your Mac password, then removes the Device Lock. The extension itself keeps blocking in the browser.'),
    commandBox(`${UNINSTALL_CMD} ${r.code}`),
    h('p', { class: 'hint' }, `This code works until ${fmtClock(r.expires)}. Getting a new code cancels this one.`),
    done,
  ));
}

export function initLock() {
  $('helper-check').onclick = checkHelper;
}
