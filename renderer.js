const AGENTS = ['claude', 'codex', 'gemini'];
const LABELS = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini', shell: 'Terminal', browser: 'Browser', model: '3D and artifacts' };
const STATES = { working: 'Working', needs: 'Needs you', done: 'Finished' };
const stage = document.getElementById('stage');
const views = new Map(); // pane id -> {pane, ws, el, term, fit, state, message, unread, ...}

let workspaces = [];
let active = null;
let fullAccess = false;
let overview = false; // Every terminal at once, small. A click zooms one in.
let solo = false; // One project fills the window. Otherwise every open project has its own share of it.
let placed = []; // where the last layout put each pane, for moving between panes with the arrow keys
let env;

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
// Fills a list anew only when it would look different. A list made anew under the mouse loses the click, and the keyboard its place.
function refill(list, items) {
  if (el('ul', {}, ...items).innerHTML === list.innerHTML) return;
  const held = list.contains(document.activeElement) && document.activeElement.dataset.key;
  const top = list.scrollTop;
  list.replaceChildren(...items);
  list.scrollTop = top;
  if (held) (list.querySelector(`[data-key="${CSS.escape(held)}"]`) || list.querySelector('[aria-current="true"]'))?.focus();
}
// Line drawings for the buttons of a pane's title bar, on a 24 by 24 grid.
const ICONS = {
  mic: 'M12 3a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM6 11a6 6 0 0 0 12 0M12 17v4',
  right: 'M4 5h16v14H4zM12 5v14',
  down: 'M4 5h16v14H4zM4 12h16',
  close: 'M7 7l10 10M17 7L7 17',
  folder: 'M3 7a1 1 0 0 1 1-1h5l2 2h8a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z',
  arrow: 'M9 6l6 6-6 6',
  ring: 'M12 3a9 9 0 1 1 0 18a9 9 0 1 1 0 -18',
  fill: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
  branch: 'M7 8v8M7 16a2 2 0 1 0 .01 0M7 4a2 2 0 1 0 .01 0M17 5a2 2 0 1 0 .01 0M17 9c0 4-10 2-10 7',
  plus: 'M12 5v14M5 12h14',
};
const icon = (name) => {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.append(Object.assign(document.createElementNS('http://www.w3.org/2000/svg', 'path')));
  svg.firstChild.setAttribute('d', ICONS[name]);
  return svg;
};
// The words of an error from the main process, without Electron's prefix.
const reason = (err) => err.message.replace(/^Error invoking remote method '[^']*': (Error: )?/, '');
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
// The small colored square that says which agent something belongs to.
const mark = (node, kind) => {
  if (AGENTS.includes(kind)) node.dataset.kind = kind;
  else delete node.dataset.kind;
  return node;
};
const focusedView = () => active && views.get(active.focus);
const newPane = () => ({ id: crypto.randomUUID(), kind: 'choose' });
const isAgent = (v) => v.running && AGENTS.includes(v.pane.kind);
// "Claude (front-end)" for an agent that works in a copy of its project, so two Claudes can be told apart.
// The second Claude in a project is "Claude 2".
const agentName = (v) => LABELS[v.pane.kind] + (v.pane.number > 1 ? ` ${v.pane.number}` : '');
const who = (v) => agentName(v) + (v.pane.copy ? ` (${v.pane.copy})` : '');
const folderOf = (v) => v.pane.cwd || v.ws.cwd;
// A terminal that was moved to another project works there, although it stays where it is on screen.
const moved = (v) => !v.pane.copy && !!v.pane.cwd && v.pane.cwd !== v.ws.cwd;
const projectName = (v) => (moved(v) ? folderName(v.pane.cwd) : v.ws.name);
const isBusy = (v) => isAgent(v) && (v.state === 'working' || v.state === 'needs');
const doing = (v) => (v.state === 'needs' ? 'waiting for you' : 'still working');
const busyCount = () => [...views.values()].filter(isBusy).length;
window.busyCount = busyCount; // main.js asks before it closes the window

let saveTimer;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 300);
}
function saveNow() {
  clearTimeout(saveTimer);
  cmux.save({
    active: workspaces.indexOf(active),
    fullAccess,
    solo,
    workspaces: workspaces.map(({ name, cwd, tree, focus, unfolded }) => ({ name, cwd, tree, focus, unfolded })),
  });
}

// ---- workspaces ----

const folderName = (cwd) => cwd.split(/[\\/]/).filter(Boolean).pop();

// When each folder was last opened in this app, for the project list's "Last opened" order.
const stored = (key, fallback) => {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? fallback;
  } catch {
    return fallback;
  }
};
const opened = stored('opened', {});
const touch = (cwd) => {
  opened[cwd] = Date.now();
  localStorage.setItem('opened', JSON.stringify(opened));
};
let projectDates = {}; // kept between openings of the list, and read again each time

function openWorkspace(cwd) {
  if (!cwd) return;
  touch(cwd);
  const pane = newPane();
  const ws = { name: folderName(cwd), cwd, tree: pane, focus: pane.id, branch: '' };
  workspaces.push(ws);
  showWorkspace(ws);
}

// Puts a new pane into a project, in half of its largest one.
function insertPane(ws, pane) {
  const share = shown().includes(ws) ? Lib.cells(shown().length)[shown().indexOf(ws)] : { w: 1, h: 1 };
  const { id, dir } = Lib.roomiest(ws.tree, stage.clientWidth * share.w, stage.clientHeight * share.h);
  ws.tree = Lib.split(ws.tree, id, dir, pane);
  ws.focus = pane.id;
}
// One more agent for a project that is open already. A start screen that is still waiting is used first.
function addAgent(ws) {
  const waiting = Lib.leaves(ws.tree).find((p) => p.kind === 'choose');
  if (waiting) ws.focus = waiting.id;
  else insertPane(ws, newPane());
  showWorkspace(ws);
}

// ---- copies of a project ----

async function readCopies(ws) {
  ws.copies = await cmux.copies(ws.cwd);
  renderSidebar();
  return ws.copies.copies;
}
const inCopy = (v, copy) => !!v.pane.copy && !!Lib.copyOf([copy], folderOf(v));
const filesLeft = (copy) => `${copy.files.length} changed file${copy.files.length === 1 ? '' : 's'}`;

// Types a prompt into an agent's terminal and sends it.
function ask(v, prompt) {
  const { state } = v;
  v.term.paste(prompt);
  // After the pasted words have arrived, so the agent reads Enter as "send". A question that came up meanwhile must not get this Enter as its answer.
  setTimeout(() => views.get(v.pane.id) === v && (v.state !== 'needs' || state === 'needs') && v.term.input('\r', true), 200);
}

// What an agent changed in its copy of a project, and the buttons that bring it into the project or delete it.
async function showCopy(ws, folder) {
  const box = document.getElementById('copy');
  const [note, buttons, list] = [el('p', {}), el('div', { className: 'pair' }), el('ul', {})];
  note.setAttribute('role', 'status');
  const title = el('h2', { textContent: 'Reading the copy' });
  const about = el('p', {});
  box.replaceChildren(title, about, note, buttons, list);
  if (!box.open) box.showModal();
  const isOpen = () => box.open && title.isConnected;
  const say = (text, ...more) => note.replaceChildren(text, ...more);
  const workers = (test) => [...views.values()].filter((v) => v.ws === ws && isAgent(v) && test(v));
  // Runs one of the buttons' actions. The buttons wait meanwhile, because git works on one thing at a time.
  const run = (doing, action) => async () => {
    buttons.querySelectorAll('button').forEach((b) => (b.disabled = true));
    say(doing);
    try {
      await action();
    } catch (err) {
      say(reason(err));
    }
    if (isOpen()) await draw();
  };
  const askButton = (v, text, prompt) => el('button', { textContent: text, onclick: () => {
    box.close();
    focusPane(v.pane.id);
    ask(v, prompt);
  } });

  async function draw() {
    const copy = Lib.copyOf(await readCopies(ws), folder);
    if (!isOpen()) return;
    if (!copy) {
      title.textContent = 'This copy is gone';
      const left = [...views.values()].find((v) => v.ws === ws && folderOf(v) === folder);
      about.textContent = left ? `Its folder was deleted. ${LABELS[left.pane.kind]} can go on in the project folder.` : 'Its folder was deleted.';
      buttons.replaceChildren(...(left ? [el('button', { className: 'create', textContent: 'Go on in the project folder', onclick: () => {
        box.close();
        moveTerminal(left, ws.cwd);
      } })] : []));
      return list.replaceChildren();
    }
    const target = ws.copies.branch || 'the project';
    const here = workers((v) => inCopy(v, copy));
    const fresh = copy.files.length > 0;
    title.textContent = copy.name;
    about.textContent = `A copy of ${ws.name} on the branch ${copy.branch || 'none'}. ${here.length ? `${here.map((v) => LABELS[v.pane.kind]).join(' and ')} work${here.length > 1 ? '' : 's'} in it. ` : ''}${fresh ? `${filesLeft(copy)} ${copy.files.length === 1 ? 'is' : 'are'} not in ${target} yet.` : `Everything in it is in ${target}.`}`;

    const merge = run(`Adding the work to ${target}`, async () => {
      const working = here.find((v) => v.state === 'working');
      if (working && !confirm(`${LABELS[working.pane.kind]} is still working in ${copy.name}. Add what it has done so far?`)) return say('');
      const result = await cmux.mergeCopy(ws.cwd, copy.dir);
      if (result.merged !== undefined) return say(`Added to ${target}. The copy stays, so its agent can go on.`);
      const names = (result.conflicts || result.blocked).join(', ');
      if (result.conflicts) {
        say(`Nothing was changed. ${target} and this copy both changed the same places in: ${names}. `,
          here[0] ? askButton(here[0], `Let ${LABELS[here[0].pane.kind]} join them`, `Merge the branch ${target} into this branch and solve the conflicts in ${names}. Keep what both sides intended, check that it works, and commit.`)
            : 'Open an agent in this copy and ask it to join the two versions.');
      } else {
        const [owner] = workers((v) => !v.pane.copy && folderOf(v) === ws.cwd);
        say(`Nothing was changed. The project folder has changes in the same files that are not committed yet: ${names}. `,
          owner ? askButton(owner, `Let ${LABELS[owner.pane.kind]} commit them`, 'Commit the current changes with a fitting message.') : 'Commit them there first, then try again.');
      }
    });
    const remove = run('Deleting the copy', async () => {
      const left = fresh || copy.commits > 0;
      if (!confirm(left ? `Delete ${copy.name} for good? ${fresh ? filesLeft(copy) : 'Commits'} in it will be lost, because they are not in ${target}.` : `Delete the copy ${copy.name}? Its work is already in ${target}.`)) return say('');
      const panes = [...views.values()].filter((v) => v.ws === ws && inCopy(v, copy));
      panes.forEach(dropPane);
      showWorkspace(ws);
      await cmux.removeCopy(ws.cwd, copy.dir, left);
      box.close();
      readCopies(ws);
    });
    const add = el('button', { className: 'create', textContent: `Add to ${target}`, title: `Merges the branch ${copy.branch} into ${target} in ${ws.cwd}`, disabled: !fresh && !copy.commits, onclick: merge });
    const open = el('button', { textContent: here.length ? 'Go to its terminal' : 'Open an agent in it', onclick: () => {
      box.close();
      if (here.length) return focusPane(here[0].pane.id);
      ws.pick = copy.dir; // the start screen then has this copy chosen
      addAgent(ws);
    } });
    buttons.replaceChildren(add, open, el('button', { textContent: 'Delete the copy', onclick: remove }));
    list.replaceChildren(...copy.files.slice(0, 200).map((f) => el('li', {}, el('small', { textContent: f.how }), f.name)),
      ...(copy.files.length > 200 ? [el('li', { textContent: `and ${copy.files.length - 200} more` })] : []));
  }
  await draw();
}

// The part of a start screen that asks where the agent works, when the project has another agent or a copy already.
// It gives the question as `node`, and `settle(kind)`, which makes a new copy if that was chosen and puts the folder into the pane.
function whereToWork(v) {
  const { ws, pane } = v;
  const { ready, copies = [] } = ws.copies || {};
  const others = [...views.values()].filter((o) => o !== v && o.ws === ws && o.running);
  const free = copies.filter((copy) => !others.some((o) => inCopy(o, copy)));
  const beside = others.filter((o) => !o.pane.copy && folderOf(o) === ws.cwd);
  if (!others.length && !free.length) return null;
  const names = [...new Set(beside.map((o) => LABELS[o.pane.kind]))].join(' and ');
  if (!ready) {
    if (!beside.length) return null;
    return { node: el('p', { className: 'where-note', textContent: `${names} already works in this folder, and both will change the same files. Separate copies need a git repository with a commit. Ask ${names} to make one, then open another pane.` }), settle: async () => {} };
  }
  const name = el('input', { type: 'text', placeholder: 'What it will work on, such as front end', maxLength: 60, spellcheck: false });
  name.setAttribute('aria-label', name.placeholder);
  const left = el('span', {});
  const option = (value, label, detail, ...more) => {
    const radio = el('input', { type: 'radio', name: `where-${pane.id}`, value });
    return el('label', {}, radio, el('span', {}, el('b', { textContent: label }), el('small', {}, detail), ...more));
  };
  const node = el('fieldset', { className: 'where-to' }, el('legend', { textContent: 'Where should it work?' }),
    option('new', 'In its own copy of the project', el('span', {}, 'It cannot overwrite the work of another agent. You add its work to the project when it is done.', left), name),
    option('folder', 'In the project folder', beside.length ? `Together with ${names}. They see each other's changes at once, and can overwrite them.` : 'Its changes are in the project at once.'),
    ...free.map((copy) => option(copy.dir, `In the copy ${copy.name}`, copy.files.length ? `${filesLeft(copy)} not in the project yet` : 'Nothing new in it')));
  const wanted = free.find((copy) => copy.dir === ws.pick) ? ws.pick : beside.length ? 'new' : 'folder';
  delete ws.pick;
  const radios = [...node.querySelectorAll('[type="radio"]')];
  radios.find((r) => r.value === wanted).checked = true;
  name.onfocus = () => (radios[0].checked = true);
  cmux.uncommitted(ws.cwd).then((n) => {
    if (n) left.textContent = ` It starts from the last commit, so it does not have the ${n === 1 ? 'one file' : `${n} files`} in the project folder that ${n === 1 ? 'is' : 'are'} not committed yet.`;
  }, () => {});
  const settle = async (kind) => {
    const chosen = radios.find((r) => r.checked).value;
    if (chosen === 'folder') return;
    const copy = chosen === 'new' ? await cmux.addCopy(ws.cwd, name.value.trim() || LABELS[kind]) : { cwd: chosen, name: free.find((c) => c.dir === chosen).name };
    Object.assign(pane, { cwd: copy.cwd, copy: copy.name });
    readCopies(ws);
  };
  return { node, settle, fresh: () => radios[0].checked };
}

// The project dropdown: the folders the agents have worked in. The folder dialog is the last choice.
// A search field that hides the buttons of a list which do not match. Enter picks the first match.
// words gives the text of a button that is searched. A button marked "always" stays.
function searchBox(box, label, words = (b) => b.textContent) {
  const none = el('p', { className: 'none', textContent: 'Nothing found.', hidden: true });
  const filter = el('input', { type: 'search', placeholder: label });
  filter.setAttribute('aria-label', label);
  filter.oninput = () => {
    const q = filter.value.trim().toLowerCase();
    const buttons = [...box.querySelectorAll('button')].filter((b) => !b.dataset.always);
    for (const b of buttons) b.hidden = !words(b).toLowerCase().includes(q);
    none.hidden = buttons.some((b) => !b.hidden);
    filter.after(none);
  };
  // In braces, because a handler that gives back false stops the key from being typed.
  filter.onkeydown = (e) => {
    if (e.key === 'Enter') box.querySelector('button:not([hidden], [data-always])')?.click();
  };
  return filter;
}

// Every skill saved in Claude, which Codex and Antigravity get too. A click names the skill in the prompt of the focused terminal.
async function showSkills() {
  const box = document.getElementById('skills');
  if (box.open) return box.close();
  let skills;
  try {
    skills = await cmux.skills();
  } catch (err) {
    box.replaceChildren(el('p', { textContent: `The skills could not be read. ${reason(err)}` }));
    return box.showModal();
  }
  const use = (name) => {
    const v = focusedView();
    if (!v?.term) return (box.querySelector('p').textContent = 'Start an agent in this pane first. Then click the skill again.');
    box.close();
    v.term.input(`Use the ${name} skill to `, true);
    v.term.focus();
  };
  box.replaceChildren(
    el('p', { textContent: 'Claude, Codex and Antigravity share these skills in every project. Click one to name it in the prompt of the terminal you are in.' }),
    searchBox(box, `Search ${skills.length} skills`),
    ...skills.map((skill) => el('button', { onclick: () => use(skill.name), title: skill.description }, skill.name, el('small', { textContent: skill.description }))));
  box.showModal();
}

// Opens the microphone and hands over each phrase as 16 kHz samples. stop() also hands over the phrase being said.
async function listen(onPhrase, onLevel) {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, noiseSuppression: true, autoGainControl: true } });
  const sound = new AudioContext({ sampleRate: 16000 });
  const end = () => {
    stream.getTracks().forEach((track) => track.stop()); // Windows then turns its microphone sign off
    sound.close();
  };
  try {
    await sound.audioWorklet.addModule('capture.js');
  } catch (err) {
    end();
    throw err;
  }
  const capture = new AudioWorkletNode(sound, 'capture');
  const cut = Lib.phrases(16000);
  capture.port.onmessage = ({ data }) => {
    cut.push(data).forEach(onPhrase);
    onLevel(cut.level);
  };
  sound.createMediaStreamSource(stream).connect(capture);
  return {
    current: cut.current, // the phrase being said, as far as it has got
    stop() {
      capture.port.onmessage = null;
      end();
      const last = cut.flush();
      if (last) onPhrase(last);
    },
  };
}
const MIC_ERRORS = {
  NotFoundError: 'No microphone found. Plug one in, or type here.',
  NotAllowedError: 'Windows blocks the microphone. Open Settings, Privacy, Microphone and let desktop apps use it. You can type here meanwhile.',
  NotReadableError: 'Another program holds the microphone. Close it, then press the microphone button.',
};

// A box to say or type a prompt in. The app listens itself and writes each phrase into the box.
// Without its speech engine it starts Windows voice typing, which writes into a normal text box and not into a terminal.
const LISTENING = 'Listening. Your words appear as you speak.';

function compose(v) {
  if (!v?.term) return;
  if (v.box) return v.box.querySelector('textarea').focus();
  const text = el('textarea', { rows: 3, placeholder: 'Say or type your prompt. Enter sends it, Shift+Enter starts a new line, Esc closes.' });
  text.setAttribute('aria-label', `Prompt for ${LABELS[v.pane.kind]}`);
  const note = el('small', { className: 'note' });
  note.setAttribute('role', 'status');
  const say = (words) => (note.textContent = words);
  let ear = null; // the open microphone
  let written = Promise.resolve(); // ends when every phrase heard so far is in the box
  let pending = 0;
  let heard = 0; // phrases that have ended
  let settled = 0; // phrases whose final words are in the box
  const drafts = new Map(); // phrase number -> its words so far, written while it is being said
  let shown = ''; // the drafts as they stand at the end of the box
  const box = el('div', { className: 'compose' });
  const isOpen = () => v.box === box;
  // The user may have gone on to another pane meanwhile. The keys typed there must not come here.
  const hasKeyboard = () => box.contains(document.activeElement);
  const join = (a, b) => (a && b && !/\s$/.test(a) ? `${a} ${b}` : a + b);
  // Puts a phrase's final words after the typed text, and the drafts of later phrases after those.
  const show = (final = '') => {
    // The drafts are replaced where they stand. Drafts that someone has edited stay as that person left them.
    const typed = text.value.endsWith(shown) ? text.value.slice(0, text.value.length - shown.length) : text.value;
    shown = [...drafts.values()].filter(Boolean).join(' ');
    text.value = join(join(typed, final), shown);
    text.scrollTop = text.scrollHeight;
  };
  const hear = (phrase) => {
    const n = ++heard;
    pending++;
    const settle = (words) => {
      settled = n;
      drafts.delete(n);
      if (isOpen()) show(words);
    };
    written = written
      .then(() => cmux.transcribe(phrase))
      .then((words) => {
        if (isOpen() && ear) say(LISTENING); // after a note about a model's download
        settle(words);
      }, (err) => {
        if (isOpen()) say(reason(err));
        settle(drafts.get(n) || ''); // the draft stays as the words of this phrase
      })
      .finally(() => --pending);
  };
  let sketching = false;
  let sketched = 0;
  // Writes the phrase being said, as far as it has got. One draft at a time and at most one a second, so they never wait in a line.
  const sketch = async () => {
    const sofar = !sketching && performance.now() - sketched > 1000 && ear?.current();
    if (!sofar) return;
    [sketching, sketched] = [true, performance.now()];
    const n = heard + 1;
    const words = await cmux.transcribe(sofar, true).catch(() => null); // A draft that fails costs nothing: the phrase is written again when it ends.
    sketching = false;
    if (words == null || n <= settled || !isOpen()) return;
    drafts.set(n, words);
    show();
  };
  const mic = el('button', { className: 'mic', onclick: () => {
    if (ear) rest();
    else wake();
    text.focus(); // so Enter and Esc work again
  } }, icon('mic'));
  const press = (on) => {
    mic.setAttribute('aria-pressed', on);
    mic.title = on ? 'Stop listening' : 'Listen to the microphone';
    mic.setAttribute('aria-label', mic.title);
    if (!on) mic.style.removeProperty('--level');
  };
  const wake = async () => {
    press(true);
    say('Starting the microphone');
    try {
      const mine = await listen(hear, (level) => {
        mic.style.setProperty('--level', level.toFixed(2));
        sketch();
      });
      if (!isOpen() || mic.getAttribute('aria-pressed') !== 'true') return mine.stop(); // closed or switched off meanwhile
      ear = mine;
      say(LISTENING);
    } catch (err) {
      press(false);
      say(MIC_ERRORS[err.name] || `The microphone did not start: ${err.message}`);
    }
    if (hasKeyboard()) text.focus();
  };
  const rest = () => {
    ear?.stop();
    ear = null;
    press(false);
    say('');
  };
  const close = () => {
    v.box = null;
    rest();
    const back = hasKeyboard();
    box.remove();
    if (back) v.term.focus();
  };
  let sending = false;
  const send = async () => {
    if (sending) return;
    sending = true;
    rest(); // hands over the phrase being said
    if (pending) say('Writing your last words');
    await written;
    if (!isOpen()) return; // closed with Esc meanwhile
    // PowerShell is what runs there now, and it would run the prompt as a command.
    if (AGENTS.includes(v.pane.kind) && !v.running) {
      sending = false;
      return say(`${LABELS[v.pane.kind]} has ended in this pane, so nothing was sent. Press Start again below, then send it.`);
    }
    const prompt = text.value.trim();
    close();
    if (prompt) ask(v, prompt);
  };
  text.onkeydown = (e) => {
    if (e.key === 'Escape') close();
    else if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      send();
    }
  };
  box.append(text, mic, el('button', { className: 'send', textContent: 'Send', onclick: send }), note);
  v.box = box;
  v.stopListening = rest;
  v.body.append(box);
  press(false);
  text.focus();
  cmux.speech().then((own) => {
    if (!isOpen()) return;
    if (own) return wake();
    mic.hidden = true;
    cmux.voice().catch(() => say('Voice typing did not start. Press the Windows key and H, or type here.'));
  });
}
cmux.onSpeech((status) => document.querySelectorAll('.compose .note').forEach((note) => (note.textContent = status)));

// The list of projects. With a terminal's view, the chosen folder becomes that terminal's own folder.
async function addWorkspace(v) {
  const box = document.getElementById('projects');
  if (box.open) return box.close();
  const folders = await cmux.projects();
  const same = (a, b) => a.toLowerCase() === b.toLowerCase();
  const choice = (label, detail, cwd, when) => {
    const open = async () => {
      box.close();
      const folder = await cwd();
      if (folder) touch(folder);
      if (v) return folder && moveTerminal(v, folder);
      // A project that is already open is shown, so one project is one workspace.
      const ws = folder && workspaces.find((w) => same(w.cwd, folder));
      if (ws) showWorkspace(ws);
      else openWorkspace(folder);
    };
    return el('button', { onclick: open, title: detail }, label, el('small', { textContent: detail }), when ? el('em', { textContent: when }) : '');
  };
  const order = el('select', { className: 'order', title: 'Order of the projects' },
    ...Object.entries({ opened: 'Last opened first', pushed: 'Last pushed to GitHub first', name: 'By name' }).map(([value, textContent]) => el('option', { value, textContent })));
  order.setAttribute('aria-label', order.title);
  order.value = stored('order', 'opened');
  const search = searchBox(box, 'Search projects', (b) => b.firstChild.textContent); // by name, because every folder has the same start
  const other = choice('Other folder', 'Any folder on this computer', cmux.pickFolder);
  other.dataset.always = true;
  const fill = () => {
    const d = (cwd) => projectDates[cwd] || {};
    const when = (cwd) => {
      const last = Math.max(d(cwd).used || 0, opened[cwd] || 0);
      return [last && `opened ${Lib.ago(last)}`, d(cwd).pushed && `pushed ${Lib.ago(d(cwd).pushed)}`].filter(Boolean).join(', ');
    };
    box.querySelectorAll('button').forEach((b) => b.remove());
    box.append(
      // The user's GitHub repositories first, under their GitHub names. Then the other folders.
      ...[true, false].flatMap((repo) => Lib.sortProjects(folders.filter((cwd) => !!d(cwd).repo === repo), order.value, projectDates, opened))
        .map((cwd) => choice((d(cwd).repo || folderName(cwd)) + (!v && workspaces.some((w) => same(w.cwd, cwd)) ? ' (open)' : ''), cwd, () => cwd, when(cwd))),
      other);
    search.oninput();
  };
  order.onchange = () => {
    localStorage.setItem('order', JSON.stringify(order.value));
    fill();
  };
  box.replaceChildren(...(v ? [el('p', { textContent: `Move ${who(v)} to another project. It starts there anew.` })] : []), search, order);
  fill();
  if (!box.open) box.showModal();
  // The push dates take a moment for many folders, so the list shows first and is put in order when they arrive.
  cmux.projectDates().then((dates) => {
    projectDates = dates;
    if (box.open && box.contains(order)) fill();
  }, () => {});
}

// Asks for a name, makes that folder next to the other projects and opens it on the choice of agent.
async function newProject() {
  const box = document.getElementById('new-project');
  if (box.open) return box.close();
  let parent = stored('parent', null) || Lib.usualParent(await cmux.projects()) || env.home;
  const name = el('input', { placeholder: 'Name of the project', required: true, maxLength: 100, autocomplete: 'off', spellcheck: false });
  name.setAttribute('aria-label', name.placeholder);
  const place = el('small', {});
  const problem = el('p', {});
  problem.setAttribute('role', 'alert');
  name.oninput = () => {
    place.textContent = `New folder: ${parent.replace(/\\?$/, '\\')}${name.value.trim() || '...'}`;
    problem.textContent = '';
  };
  const elsewhere = async () => {
    const folder = await cmux.pickFolder('Where new projects go');
    if (!folder) return;
    parent = folder;
    localStorage.setItem('parent', JSON.stringify(folder));
    name.oninput();
    name.focus();
  };
  const create = el('button', { className: 'create', textContent: 'Create project' });
  const form = el('form', {}, name, place, problem,
    el('div', { className: 'pair' }, create, el('button', { type: 'button', textContent: 'Other place', onclick: elsewhere })));
  form.onsubmit = async (e) => {
    e.preventDefault();
    create.disabled = true; // A second Enter would report the folder that the first one just made.
    try {
      const cwd = await cmux.createProject(parent, name.value.trim());
      box.close();
      openWorkspace(cwd);
    } catch (err) {
      problem.textContent = reason(err);
      create.disabled = false;
    }
  };
  name.oninput();
  box.replaceChildren(form);
  if (!box.open) box.showModal();
}

// Starts a pane's program again, in place. `cont` asks the agent to go on with its conversation.
// A line under the terminal with a button that starts its program again. What it wrote stays above.
function ended(v, text) {
  v.running = false;
  setStatus(v, { state: null, message: '' });
  lineUnder(v, text, el('button', { textContent: 'Start again', onclick: () => restart(v, !!v.pane.used) }));
}
function lineUnder(v, text, ...buttons) {
  v.body.querySelector('.ended')?.remove();
  const words = el('span', { textContent: text, title: text });
  const bar = el('div', { className: 'ended' }, words, ...buttons);
  bar.setAttribute('role', 'status');
  v.body.append(bar);
  return words;
}

// An agent that was stopped at its work, by closing the window or by a crash, goes on with it only when the user says so.
const goOn = new Set(); // ids of the panes whose agent is asked to go on at its next start
function askToContinue(v) {
  const { pane } = v;
  const { state, text } = pane.task;
  v.asks = () => {
    v.asks = null;
    delete pane.task;
    v.body.querySelector('.ended')?.remove();
    save();
    renderSidebar();
  };
  // Without the session's id it is not certain that this conversation is the one that was stopped, so nothing is sent to it.
  const known = !!pane.sessionId;
  const words = (task) => `${agentName(v)} was stopped while it ${state === 'needs' ? 'waited for you' : 'was working'}${task ? `: ${task}` : ''}. ${known ? 'Continue?' : 'Ask it to go on in its conversation.'}`;
  const go = el('button', { textContent: 'Continue', onclick: () => {
    if (isBusy(v) && !confirm(`${who(v)} is ${doing(v)}. Stop it and go on with its earlier work?`)) return;
    goOn.add(pane.id);
    restart(v, true);
  } });
  const line = lineUnder(v, words(text), ...(known ? [go] : []), el('button', { textContent: known ? 'Not now' : 'OK', onclick: () => {
    v.asks();
    v.term.focus();
  } }));
  // Codex and Antigravity do not report their prompts. Their records name the session.
  if (!text && known) readProgress().then(() => (line.textContent = line.title = words(progress.find((s) => s.id === pane.sessionId)?.title)));
}
// The panes that ask, and those of projects that were not on screen yet.
const stopped = () => workspaces.flatMap((ws) => Lib.leaves(ws.tree).filter((pane) => {
  const v = views.get(pane.id);
  return pane.task && pane.sessionId && AGENTS.includes(pane.kind) && (!v || (v.asks && !isBusy(v)));
}).map((pane) => ({ ws, pane })));
function continueAll() {
  stopped().forEach(({ pane }) => goOn.add(pane.id));
  startGoing();
}
// Starts the panes in goOn, also those of projects that are not on screen, and comes back to the current one.
function startGoing() {
  const was = active;
  const { focus } = was;
  for (const ws of workspaces) {
    for (const pane of Lib.leaves(ws.tree)) {
      if (!goOn.has(pane.id)) continue;
      if (!shown().includes(ws)) showWorkspace(ws); // starts its terminals, if this is the first time it shows
      if (goOn.has(pane.id)) restart(views.get(pane.id), true);
    }
  }
  was.focus = focus;
  showWorkspace(was);
}

// Restarts the whole app. Every agent at work is told to end its turn first, and goes on by itself afterwards, because the restart was asked for.
// asker is the pane whose agent asked for it, if one did.
let patience = 120000; // after this long the user is offered to restart without waiting
let leaving = null; // the timer of a restart that waits
function restartApp(asker) {
  if (leaving) return;
  const line = document.getElementById('restarting');
  const [words, now, cancel] = line.children;
  const start = Date.now();
  const told = new Map(); // the view of each agent that was told -> its task
  const still = (v) => views.get(v.pane.id) === v && isAgent(v) && v.state !== 'needs'; // An agent that asks something needs its answer first.
  const stop = () => {
    clearInterval(leaving);
    leaving = null;
    line.hidden = true;
  };
  const go = () => {
    stop();
    for (const [v, task] of told) if (still(v)) v.pane.task = { ...task, go: true };
    saveNow();
    cmux.restart();
  };
  const check = () => {
    const busy = [...views.values()].filter((v) => isAgent(v) && v.state === 'working');
    if (!busy.length) return go();
    for (const v of busy) {
      if (told.has(v)) continue;
      told.set(v, v.pane.task);
      ask(v, Lib.NOTES.wrapUp);
    }
    const late = Date.now() - start > patience;
    const names = busy.map((v) => `${who(v)} in ${projectName(v)}`).join(', ');
    const text = late ? `Still working: ${names}. Restart anyway?` : `cmux restarts when these agents have ended their turn: ${names}`;
    if (words.textContent !== text) words.textContent = text; // It is read aloud when it changes.
    now.hidden = !late;
    line.hidden = false;
  };
  now.onclick = go;
  cancel.onclick = () => {
    stop();
    for (const v of told.keys()) if (still(v)) ask(v, Lib.NOTES.stay);
  };
  const v = views.get(asker);
  if (v && isAgent(v) && !isBusy(v)) setStatus(v, { state: 'working' }); // It is running the command that asked.
  leaving = setInterval(check, 1000);
  check();
}

function restart(v, cont) {
  const { pane, ws } = v;
  destroyView(v);
  const next = createView(ws, pane);
  next.cont = cont;
  layout();
  fill(next);
  focusPane(pane.id);
}

// Moves one terminal to another project folder. Its agent starts fresh there, because a conversation belongs to its folder.
function moveTerminal(v, folder) {
  const { pane } = v;
  if (isBusy(v)) {
    if (!confirm(`${who(v)} is ${doing(v)}. Stop it and start it in ${folderName(folder)}?`)) return;
  }
  else if (isAgent(v) && pane.used && !confirm(`Move ${who(v)} to ${folderName(folder)}? It starts a new conversation there. "Pick up an earlier session" in ${projectName(v)} brings this one back.`)) return;
  pane.cwd = folder;
  delete pane.copy;
  delete pane.sessionId;
  delete pane.resume;
  delete pane.used;
  delete pane.made;
  delete pane.task;
  restart(v, false);
}

// The projects whose panes are in the main area: all the open ones side by side, or only the current one.
const shown = () => (overview ? [] : solo || workspaces.length < 2 ? [active].filter(Boolean) : workspaces);
function showWorkspace(ws) {
  active = ws;
  overview = false;
  const fresh = shown().flatMap((w) => Lib.leaves(w.tree).filter((pane) => !views.has(pane.id)).map((pane) => createView(w, pane)));
  layout();
  fresh.forEach(fill); // After layout, so a terminal starts at its real size and is not resized mid-output.
  if (ws) focusPane(ws.focus);
  renderSidebar(); // At once: the dates that refreshWorkspaces reads can take seconds.
  refreshWorkspaces();
}
function toggleSolo(ws = active) {
  if (workspaces.length < 2 || !ws) return;
  solo = !solo;
  showWorkspace(ws);
}
function toggleSidebar() {
  const hidden = document.body.classList.toggle('narrow');
  localStorage.setItem('sidebar', hidden ? 'hidden' : 'shown');
  const button = document.getElementById('hide-sidebar');
  button.title = `${hidden ? 'Show' : 'Hide'} the sidebar (Ctrl+Shift+B)`;
  button.setAttribute('aria-label', button.title);
  button.setAttribute('aria-expanded', !hidden);
}

function closeWorkspace(ws) {
  const open = Lib.leaves(ws.tree).map((p) => views.get(p.id)).filter(Boolean);
  const busy = open.find(isBusy);
  if (busy && !confirm(`${who(busy)} is ${doing(busy)} in ${ws.name}. Stop it?`)) return;
  open.forEach(destroyView);
  const i = workspaces.indexOf(ws);
  workspaces.splice(i, 1);
  showWorkspace(active === ws ? workspaces[Math.min(i, workspaces.length - 1)] || null : active); // The others share the room it leaves.
  save();
}

// Branch, pull request and listening ports of every workspace.
async function refreshWorkspaces() {
  const list = [...workspaces];
  const [ports] = await Promise.all([
    cmux.ports(list.map((ws) => Lib.leaves(ws.tree).map((p) => p.id))),
    ...list.map(async (ws) => {
      [ws.branch, ws.copies] = await Promise.all([cmux.branch(ws.cwd), cmux.copies(ws.cwd)]);
      ws.pr = ws.branch ? await cmux.pr(ws.cwd, ws.branch) : null;
    }),
  ]);
  list.forEach((ws, i) => (ws.ports = ports[i]));
  renderSidebar();
}

// The running terminals of a project, one line each, under its line in the sidebar. A click goes to that terminal.
// "2 terminals" for the panes of a project that was not on screen since the app started.
function saved(ws) {
  const n = Lib.leaves(ws.tree).filter((p) => p.kind !== 'choose' && !views.has(p.id)).length;
  return n && `${n} terminal${n > 1 ? 's' : ''}`;
}

function threadList(ws) {
  const running = Lib.leaves(ws.tree).map((p) => views.get(p.id)).filter((v) => v?.running);
  return el('ul', { className: 'threads' }, ...(running.length ? running : [null]).map((v) => {
    if (!v) return el('li', { textContent: saved(ws) ? `${saved(ws)} saved. Open the project to start.` : 'Nothing is running here.' });
    const status = el('span', { className: 'status', textContent: STATES[v.state] || (isAgent(v) ? 'Ready' : '') });
    status.dataset.state = v.state || '';
    const button = el('button', { title: v.message || '', onclick: () => focusPane(v.pane.id) }, mark(el('b', { textContent: who(v) + (moved(v) ? ` in ${projectName(v)}` : '') }), v.pane.kind), status);
    button.dataset.key = `t:${v.pane.id}`;
    if (v.state && v.message) button.append(el('small', { textContent: v.message }));
    return el('li', {}, button);
  }));
}

function renderSidebar() {
  const list = document.getElementById('workspaces');
  refill(list, workspaces.map((ws, i) => {
      const agents = Lib.leaves(ws.tree).map((p) => views.get(p.id)).filter((v) => v?.state);
      const top = ['needs', 'working', 'done'].flatMap((s) => agents.filter((v) => v.state === s))[0];
      const button = el('button', { className: 'ws', title: `${ws.cwd}${i < 9 ? `\nCtrl+${i + 1}` : ''}`, onclick: () => showWorkspace(ws) },
        el('span', { className: 'name', textContent: ws.name }));
      if (ws.branch) button.append(el('span', { className: 'meta', textContent: ws.branch }));
      if (ws.ports?.length) button.append(el('span', { className: 'meta ports', textContent: `Ports ${ws.ports.join(', ')}` }));
      if (top && !ws.unfolded) {
        const status = el('span', { className: 'status', textContent: `${who(top)}: ${STATES[top.state]}` });
        status.dataset.state = top.state;
        button.append(status);
        if (top.message) button.append(el('span', { className: 'meta', textContent: top.message }));
      }
      button.dataset.state = top?.state || '';
      button.classList.toggle('unread', agents.some((v) => v.unread));
      button.setAttribute('aria-current', ws === active);
      const close = el('button', { className: 'ws-close', textContent: '×', onclick: () => closeWorkspace(ws) });
      close.setAttribute('aria-label', `Close workspace ${ws.name}`);
      const add = el('button', { className: 'ws-add', title: `Add an agent to ${ws.name}`, onclick: () => addAgent(ws) }, icon('plus'));
      add.setAttribute('aria-label', add.title);
      const arrow = el('button', { className: 'ws-arrow', title: `${ws.unfolded ? 'Hide' : 'Show'} what is running in ${ws.name}`, onclick: () => {
        ws.unfolded = !ws.unfolded;
        save();
        renderSidebar();
        list.children[i].querySelector('.ws-arrow').focus(); // The list was made anew.
      } }, icon('arrow'));
      arrow.setAttribute('aria-label', arrow.title);
      arrow.setAttribute('aria-expanded', !!ws.unfolded);
      const item = el('li', {}, arrow, button, add, close);
      if (ws.pr) {
        const { number, state, url } = ws.pr;
        item.append(el('a', { className: 'pr', href: url, textContent: `Pull request #${number}, ${state}`, onclick: (e) => {
          e.preventDefault();
          cmux.openExternal(url);
        } }));
      }
      if (ws.unfolded) item.append(threadList(ws));
      for (const [node, key] of [[button, 'w'], [arrow, 'a'], [add, 'n'], [close, 'x']]) node.dataset.key = `${key}:${ws.cwd}`;
      return item;
    }));
  renderCounts();
  document.getElementById('next-unread').disabled = !waiting().length;
  // One agent on screen has its own button.
  const left = stopped();
  const all = document.getElementById('continue-all');
  all.hidden = left.length < 2 && !left.some(({ pane }) => !views.has(pane.id));
  all.lastChild.textContent = left.length > 1 ? `Continue all ${left.length} agents` : 'Continue 1 agent';
  renderRecent();
  renderTree(); // Every change of a pane's state comes through here, and so does refreshWorkspaces every 15 seconds, which keeps the ages right.
}

// The projects that are not open, by name, last opened first. One click opens one on its start screen.
let knownFolders = [];
function renderRecent() {
  const isOpen = (cwd) => workspaces.some((w) => w.cwd.toLowerCase() === cwd.toLowerCase());
  const last = (cwd) => Math.max(projectDates[cwd]?.used || 0, opened[cwd] || 0, projectDates[cwd]?.pushed || 0);
  // With GitHub reachable, the list is the user's repositories under their GitHub names, and the folders used in the last 14 days,
  // so a project just made in Claude, Codex or Antigravity is there before it is on GitHub. Older folders stay in the list at the top left.
  const github = knownFolders.some((cwd) => projectDates[cwd]?.repo);
  const listed = knownFolders.filter((cwd) => !github || projectDates[cwd]?.repo || Date.now() - last(cwd) < 14 * 86400000);
  const folders = Lib.sortProjects(listed.filter((cwd) => !isOpen(cwd)), 'recent', projectDates, opened);
  // Two folders with one name also show the folder they are in.
  const all = listed.map(folderName);
  const label = (cwd) => {
    const name = folderName(cwd);
    if (projectDates[cwd]?.repo) return projectDates[cwd].repo;
    return all.indexOf(name) === all.lastIndexOf(name) ? name : `${name} in ${folderName(cwd.slice(0, -name.length - 1)) || cwd}`;
  };
  document.getElementById('recent-label').textContent = github ? 'Your projects' : 'Recent projects';
  document.getElementById('recent-label').hidden = !folders.length;
  refill(document.getElementById('recent'), folders.map((cwd) => {
    const button = el('button', { title: `${cwd}\nOpen this project`, onclick: () => openWorkspace(cwd) }, el('b', { textContent: label(cwd) }), el('small', { textContent: Lib.ago(last(cwd)) }));
    button.dataset.key = `r:${cwd}`;
    return el('li', {}, button);
  }));
}
let datesRead = 0;
async function refreshRecent(folders) {
  knownFolders = folders;
  datesRead = Date.now();
  renderRecent();
  projectDates = await cmux.projectDates();
  renderRecent();
}

// Takes over projects that were made or removed in another program. The dates take a git run per folder, so they are read again
// only when the set of folders changed, or once a minute when the user comes back to this window.
async function syncProjects(back = false) {
  const folders = await cmux.projects();
  if (!folders.length) return; // A record was being written. The next round reads it.
  const changed = folders.length !== knownFolders.length || folders.some((cwd) => !knownFolders.includes(cwd));
  if (changed || (back && Date.now() - datesRead > 60000)) await refreshRecent(folders);
}

// ---- progress of every project ----

const STEPS = { done: 'Done', doing: 'In progress', todo: 'Not started' };
const NO_SESSION = { '': 'No project is open, and no agent has worked on this computer yet.', working: 'No session is working.', needs: 'No session needs you.', done: 'No session is finished.' };
let progress = null; // every agent session on this computer as main.js read it, null before the first reading
let reading; // the first reading, asked for once
let treeFilter = stored('treeFilter', ''); // the one state to show, or '' for every session
const treeOpen = stored('treeOpen', {}); // project or session -> unfolded, where the user chose
let drawn = ''; // what the tree shows, so a pane's status change does not rebuild the same rows under the mouse
const unfolded = new Set(); // what unfolded by itself while its agent worked. It stays so, because a row must not fold away under the eye when the agent finishes.

// The agents' records are read from the first time they are needed, so a window that needs none reads none.
let progressError = '';
const readProgress = () => (reading ??= cmux.progress().then(showProgress, (err) => {
  progressError = reason(err);
  showProgress([]);
}));

function showProgress(list) {
  if (progress) {
    // A session that is written for the first time belongs to the pane where its prompt was sent. The pane goes on with it after a restart.
    const known = new Set(progress.map((s) => s.id));
    for (const s of list) {
      if (s.agent === 'claude' || known.has(s.id)) continue;
      const panes = [...views.values()].filter(isAgent).map((v) => ({ id: v.pane.id, kind: v.pane.kind, cwd: folderOf(v), started: v.started, sent: v.sent || 0 }));
      const v = views.get(Lib.newSessionPane(s, panes));
      if (v) v.pane.sessionId = s.id;
    }
    save();
  }
  progress = list;
  renderTree();
}

// How many agents work and wait, on the button that shows the tasks.
function renderCounts() {
  const button = document.getElementById('tree-button');
  const count = (state) => [...views.values()].filter((v) => isAgent(v) && v.state === state).length;
  const parts = [['needs', 'needs you', 'need you'], ['working', 'working', 'working']].map(([state, one, many]) => [state, count(state), count(state) === 1 ? one : many]).filter(([, n]) => n);
  button.querySelector('.counts').replaceChildren(...parts.map(([state, n]) => {
    const node = el('span', { className: 'status', textContent: n });
    node.dataset.state = state;
    return node;
  }));
  button.setAttribute('aria-label', ['Tasks', ...parts.map(([, n, words]) => `${n} ${words}`)].join(', '));
}

function toggleTree() {
  const tree = document.getElementById('tree');
  const inside = tree.contains(document.activeElement);
  tree.hidden = !tree.hidden;
  localStorage.setItem('tree', tree.hidden ? 'hidden' : 'shown');
  document.getElementById('tree-button').setAttribute('aria-pressed', !tree.hidden);
  if (tree.hidden) {
    if (inside) focusedView()?.term?.focus(); // The keyboard was in the tree, and goes back to the terminal.
    return;
  }
  readProgress();
  renderTree();
}

// Goes to the terminal that runs a session. A session without one opens in a pane of its project, where its agent goes on with it.
function openSession(s) {
  if (views.has(s.pane)) return focusPane(s.pane);
  // A pane that holds this session already, in a project that is not on screen or with an agent that has ended, starts on it again.
  // A second pane would be a second agent that writes to the same session.
  for (const held of workspaces) {
    const pane = Lib.leaves(held.tree).find((p) => p.kind === s.agent && p.sessionId === s.id);
    if (!pane) continue;
    if (views.has(pane.id)) return views.get(pane.id).running ? focusPane(pane.id) : restart(views.get(pane.id), false);
    held.focus = pane.id;
    return showWorkspace(held);
  }
  if ((s.state === 'working' || s.state === 'needs') && !confirm(`${LABELS[s.agent]} is working on this in another window or app. Two agents on one session mix up its record. Open it here too?`)) return;
  let ws = workspaces.find((w) => w.cwd.toLowerCase() === s.cwd.toLowerCase());
  // The project's start screen gives way to the agent. Without one, the agent gets a pane beside the focused one.
  let pane = ws && Lib.leaves(ws.tree).find((p) => p.kind === 'choose');
  if (pane) {
    if (views.has(pane.id)) destroyView(views.get(pane.id));
  } else {
    pane = newPane();
    if (ws) insertPane(ws, pane);
    else {
      touch(s.cwd);
      workspaces.push((ws = { name: folderName(s.cwd), cwd: s.cwd, tree: pane, focus: pane.id, branch: '' }));
    }
  }
  Object.assign(pane, { kind: s.agent, sessionId: s.id, ...(s.copy && { cwd: s.folder, copy: s.copy }) });
  ws.focus = pane.id;
  showWorkspace(ws);
}

// Project, then its sessions with the newest first, then the steps each agent wrote down for itself.
function renderTree() {
  const tree = document.getElementById('tree');
  if (tree.hidden) return;
  for (const b of tree.querySelectorAll('.filters button')) b.setAttribute('aria-pressed', b.dataset.filter === treeFilter);
  const list = document.getElementById('tree-list');
  if (!progress) return list.replaceChildren(el('li', { className: 'none', textContent: 'Reading the sessions of Claude, Codex and Gemini.' }));
  const now = Date.now();
  const panes = [...views.values()].filter(isAgent).map((v) => ({ id: v.pane.id, kind: v.pane.kind, cwd: folderOf(v), sessionId: v.pane.sessionId, started: v.started, idle: !v.sent && !v.state }));
  const runs = Lib.sessionPanes(progress, panes);
  const sessions = progress.map((s) => {
    const v = views.get(runs.get(s));
    const state = Lib.sessionState(s, v?.state, now);
    // A pane knows when its agent was given the task. For any other session the last line of its record is all there is.
    const busy = v?.since && state !== 'done' && Lib.lasting(v.since, now);
    return { ...s, pane: runs.get(s), state, age: busy || Lib.since(s.time, now) };
  });
  // An agent whose record is not there yet, or cannot be matched to its pane, still counts as a task.
  const matched = new Set(runs.values());
  const alone = [...views.values()].filter((v) => isAgent(v) && v.since && !matched.has(v.pane.id)).map((v) => ({
    agent: v.pane.kind, id: v.pane.id, pane: v.pane.id, cwd: v.pane.copy ? v.ws.cwd : folderOf(v), copy: v.pane.copy, folder: folderOf(v), title: v.pane.kind === 'claude' ? v.message : '', state: v.state, steps: [], time: now, age: Lib.lasting(v.since, now),
  }));
  const all = [...sessions, ...alone];
  const projects = Lib.progressTree(all, workspaces.map((w) => w.cwd), treeFilter);
  // Two projects with one name also show the folder they are in.
  const names = projects.map((p) => projectDates[p.cwd]?.repo || folderName(p.cwd));
  const labels = names.map((name, i) => (names.indexOf(name) === names.lastIndexOf(name) ? name : `${name} in ${projects[i].cwd.split(/[\\/]/).filter(Boolean).slice(-2)[0]}`));
  // Without the times, which change with every line an agent writes. The rows show ages, and a list made anew under the mouse loses a click.
  const copiesOf = (cwd) => workspaces.find((w) => w.cwd.toLowerCase() === cwd.toLowerCase())?.copies;
  const running = Lib.tasks(all);
  const sig = JSON.stringify([projects, labels, treeFilter, treeOpen, running, projects.map((p) => copiesOf(p.cwd))], (key, value) => (key === 'time' || key === 'started' ? undefined : value));
  if (sig === drawn) return;
  drawn = sig;

  // A project or session whose agent works or waits unfolds by itself, until the user folds it.
  const busy = (key, state) => {
    if (state === 'working' || state === 'needs') unfolded.add(key);
    return unfolded.has(key);
  };
  const fold = (key, open) => () => {
    treeOpen[key] = !open;
    localStorage.setItem('treeOpen', JSON.stringify(treeOpen));
    renderTree();
  };
  const bar = (row, done, total, what) => {
    const steps = el('progress', { max: total, value: done });
    steps.setAttribute('aria-label', `Steps done in ${what}`);
    row.append(el('span', { className: 'count', textContent: `${done} of ${total}` }), steps);
  };
  const nameOf = (s) => s.title || `${LABELS[s.agent]} session`;
  // One running task: what it is about, who does it and where, for how long, and how far it is.
  const taskRow = (s) => {
    const name = nameOf(s);
    const status = el('span', { className: 'status', textContent: STATES[s.state] });
    status.dataset.state = s.state;
    const project = projectDates[s.cwd]?.repo || folderName(s.cwd);
    const row = el('button', { className: 'row', title: `${name}\n${s.pane ? 'Go to its terminal' : 'It runs outside this app. Open it here once it has finished'}`, onclick: () => (s.pane ? focusPane(s.pane) : undefined), disabled: !s.pane },
      mark(el('b', { textContent: name }), s.agent), el('small', { textContent: s.age }),
      el('small', { className: 'by', textContent: `${views.has(s.pane) ? agentName(views.get(s.pane)) : LABELS[s.agent]} in ${project}${s.copy ? `, ${s.copy}` : ''}` }), status);
    row.dataset.key = `n:${s.agent}:${s.id}`;
    const copy = s.copy && Lib.copyOf(copiesOf(s.cwd)?.copies, s.folder);
    if (s.steps.length) bar(row, s.steps.filter((step) => step.state === 'done').length, s.steps.length, name);
    else if (copy) row.append(el('small', { className: 'by', textContent: copy.files.length ? filesLeft(copy) : 'No files changed yet' }));
    const doing = s.steps.find((step) => step.state === 'doing');
    if (doing) row.append(el('small', { className: 'by', textContent: `Now: ${doing.text}` }));
    return el('li', {}, row);
  };
  const sessionRow = (s) => {
    const key = `${s.agent}:${s.id}`;
    const title = nameOf(s);
    const open = s.total > 0 && (treeOpen[key] ?? busy(key, s.state));
    const status = el('span', { className: 'status', textContent: STATES[s.state] || '' });
    status.dataset.state = s.state;
    const row = el('button', { className: 'row', title: `${title}\n${s.pane ? 'Go to its terminal' : `Open it in a ${LABELS[s.agent]} pane`}`, onclick: () => openSession(s) },
      mark(el('b', { textContent: title }), s.agent), el('small', { textContent: s.age }), status);
    row.dataset.key = `s:${key}`;
    const item = el('li', { className: 'session' }, row);
    item.dataset.state = s.state;
    if (!s.total) return item; // An agent that wrote down no steps shows its state only.
    bar(row, s.done, s.total, title);
    const arrow = el('button', { className: 'fold', title: `${open ? 'Hide' : 'Show'} the steps`, onclick: fold(key, open) }, icon('arrow'));
    arrow.dataset.key = `f:${key}`;
    arrow.setAttribute('aria-label', `Steps of ${title}`);
    arrow.setAttribute('aria-expanded', open);
    item.prepend(arrow);
    if (open) item.append(el('ul', { className: 'steps' }, ...s.steps.map((step) => {
      const line = el('li', {}, el('span', { className: 'sr', textContent: `${STEPS[step.state]}: ` }), step.text);
      line.dataset.state = step.state;
      return line;
    })));
    return item;
  };
  const rows = projects.map((p, i) => {
    const key = `p:${p.cwd.toLowerCase()}`;
    // A filter is a search for its sessions, so they show. So do the branches of a project that has copies.
    const open = treeOpen[key] ?? (busy(key, p.state) || !!treeFilter || copiesOf(p.cwd)?.copies.length > 0);
    const dot = el('i', { className: 'dot' });
    dot.dataset.state = p.state;
    const row = el('button', { className: 'row', title: p.cwd, onclick: fold(key, open) }, icon('arrow'), dot, el('b', { textContent: labels[i] }));
    row.dataset.key = key;
    row.setAttribute('aria-expanded', open);
    if (p.state) row.append(el('span', { className: 'sr', textContent: `, ${STATES[p.state]}, ` }));
    if (p.needs) row.append(el('span', { className: 'needs', textContent: p.needs > 1 ? `${p.needs} need you` : '1 needs you' }));
    if (p.total) bar(row, p.done, p.total, labels[i]);
    const item = el('li', {}, row);
    if (!open) return item;
    const branches = Lib.branches(p.sessions, copiesOf(p.cwd)?.copies).filter((b) => !treeFilter || b.sessions.length);
    const none = () => el('li', { className: 'none', textContent: 'No sessions yet.' });
    if (!branches.some((b) => b.dir)) {
      item.append(el('ul', {}, ...(p.sessions.length ? p.sessions.map(sessionRow) : [none()])));
      return item;
    }
    // The project folder's own branch is the trunk, and each copy branches off it.
    item.append(el('ul', { className: 'branches' }, ...branches.map(({ dir, name, copy, sessions: under }) => {
      const label = dir ? name : copiesOf(p.cwd)?.branch || 'Project folder';
      const about = !dir ? 'project folder' : !copy ? 'copy' : copy.files.length ? `${filesLeft(copy)} to add` : 'nothing to add';
      const ws = copy && workspaces.find((w) => w.copies?.copies.includes(copy));
      const row = el(ws ? 'button' : 'div', { className: 'row branch', title: ws ? `${dir}\nShow its changes and add them to the project` : dir || p.cwd }, icon('branch'), el('b', { textContent: label }), el('small', { textContent: about }));
      if (ws) row.onclick = () => showCopy(ws, dir);
      row.dataset.key = `b:${dir || p.cwd}`;
      return el('li', {}, row, el('ul', {}, ...(under.length ? under.map(sessionRow) : [none()])));
    })));
    return item;
  });
  // The list is made anew, so the scroll position and the keyboard's place are put back.
  const [top, focus] = [list.scrollTop, list.contains(document.activeElement) && document.activeElement.dataset.key];
  list.replaceChildren(...(rows.length ? rows : [el('li', { className: 'none', textContent: progressError ? `The agents' records could not be read. ${progressError}` : NO_SESSION[treeFilter] })]));
  list.scrollTop = top;
  const nowList = document.getElementById('now');
  const nowFocus = nowList.contains(document.activeElement) && document.activeElement.dataset.key;
  nowList.replaceChildren(...(running.length ? running.map(taskRow) : [el('li', { className: 'none', textContent: 'No agent is working. Give one a task, and it shows here.' })]));
  if (focus || nowFocus) tree.querySelector(`[data-key="${CSS.escape(focus || nowFocus)}"]`)?.focus();
}

// ---- usage of the plans ----

const plans = {}; // agent -> {limits, at}, the last figures that arrived
let asking = false;
function ring(agent) {
  // The fuller of the session and the week, because that one stops the agent first. A limit of a single model stops only that model.
  const used = Math.max(0, ...(plans[agent]?.limits || []).filter((l) => !l.only).map((l) => l.used));
  const svg = icon('ring');
  svg.classList.add('ring');
  svg.dataset.agent = agent;
  const arc = svg.firstChild.cloneNode();
  svg.firstChild.classList.add('track');
  arc.classList.add('used');
  arc.setAttribute('pathLength', 100);
  arc.setAttribute('stroke-dasharray', `${used} 100`);
  if (used) svg.append(arc);
  return { svg, text: plans[agent] ? `${LABELS[agent]} ${used}% used` : `${LABELS[agent]} unknown` };
}
function renderUsage() {
  const button = document.getElementById('usage-button');
  const rings = AGENTS.map(ring);
  button.lastChild.replaceChildren(...rings.map((r) => r.svg));
  button.title = `How much of each plan is used up\n${rings.map((r) => r.text).join('\n')}`;
  button.setAttribute('aria-label', `Usage. ${rings.map((r) => r.text).join(', ')}`);
  const time = (ms, style) => new Date(ms).toLocaleString('en-US', { hour: 'numeric', minute: '2-digit', ...style });
  document.getElementById('usage').replaceChildren(...AGENTS.flatMap((agent) => {
    const plan = plans[agent];
    const head = el('h3', {}, mark(el('span', { textContent: LABELS[agent] }), agent), el('small', { textContent: plan ? `as of ${time(plan.at)}` : '' }));
    if (!plan) return [head, el('p', { textContent: asking ? 'Asking for the figures' : `No figures. Start ${LABELS[agent]} in a pane and check that it is signed in to a plan.` })];
    return [head, ...plan.limits.map(({ name, used, resets, only }) => {
      const meter = el('meter', { max: 100, value: used });
      meter.setAttribute('aria-label', `${LABELS[agent]}, ${name}`);
      return el('div', { className: `limit${used >= 80 ? ' high' : ''}` },
        el('span', { textContent: only ? `${name}, ${only} only` : name }),
        el('span', { textContent: `${used}% used, ${100 - used}% left` }),
        meter,
        el('small', { textContent: resets ? `Starts again ${time(resets, { weekday: 'short', month: 'short', day: 'numeric' })}` : 'Nothing used yet' }));
    })];
  }));
}
// Each agent's program is started to ask it, so this runs every five minutes and when the panel opens, and never for a minimized window.
async function refreshUsage() {
  if (asking || document.hidden) return;
  asking = true;
  renderUsage();
  try {
    const now = await cmux.usage();
    // An agent that did not answer keeps its last figures, with the time they are from.
    for (const agent of AGENTS) if (now[agent].length) plans[agent] = { limits: now[agent], at: Date.now() };
  } finally {
    asking = false;
    renderUsage();
  }
}
function showUsage() {
  const box = document.getElementById('usage');
  if (box.open) return box.close();
  box.showModal();
  refreshUsage();
}

// ---- full access ----

function toggleFullAccess() {
  if (!fullAccess && !confirm(
    'Turn on full access?\n\n' +
    'Claude, Codex and Gemini will run commands, change or delete any file your Windows account can reach, and use the internet, all without asking you first. ' +
    'A mistake, or an instruction hidden in a file or web page, can do damage that cannot be undone.\n\n' +
    'This applies to agents you start from now on, and stays on until you turn it off.'
  )) return;
  fullAccess = !fullAccess;
  renderFullAccess();
  save();
}

function renderFullAccess() {
  const button = document.getElementById('full-access');
  button.textContent = `Full access: ${fullAccess ? 'on' : 'off'}`;
  button.title = 'When on, new agents never ask for permission';
  button.setAttribute('aria-pressed', fullAccess);
}

// ---- layout ----

const CAPTION = 49; // height of a tile's caption with its line, as style.css sets it
const STRIP_TILE = 224; // width of a tile's picture in the strip: the strip's 248 less its line, its padding and the tile's border

function layout() {
  document.getElementById('new-workspace').replaceChildren(el('span', { textContent: active ? active.name : 'Choose a project' }), ' \u25BE');
  document.getElementById('overview').setAttribute('aria-pressed', overview);
  const strip = document.getElementById('strip');
  const old = [...stage.querySelectorAll('.bar, .empty, .overview')];
  const main = { panes: [], bars: [] };
  const open = shown();
  Lib.cells(open.length).forEach((cell, i) => Lib.rects(open[i].tree, cell, main));
  placed = main.panes;
  stage.classList.toggle('alone', workspaces.length < 2);
  const inMain = new Set(main.panes.map((r) => r.id));
  // A terminal that leaves the main area keeps its size, so its agent is not asked to redraw.
  for (const v of views.values()) {
    if (inMain.has(v.pane.id) || v.el.parentNode !== stage || !v.placed) continue;
    const box = v.el.getBoundingClientRect();
    if (box.width > 40 && box.height > 40) v.full = { w: box.width, h: box.height };
  }
  // Terminals outside the main area are shown small: all of them in the overview, the other projects' in the strip.
  const small = [...views.values()].filter((v) => v.term && v.full && !inMain.has(v.pane.id));
  for (const r of main.panes) {
    const v = views.get(r.id);
    if (!v) continue; // A pane whose view is being replaced.
    if (v.el.parentNode !== stage) stage.append(v.el);
    v.placed = true;
    Object.assign(v.el.style, {
      left: r.x * 100 + '%', top: r.y * 100 + '%', width: r.w * 100 + '%', height: r.h * 100 + '%', transform: '',
    });
  }
  for (const b of main.bars) stage.append(createBar(b));
  if (overview) {
    strip.hidden = true;
    const idle = workspaces.filter((ws) => !small.some((v) => v.ws === ws));
    const { width, height } = stage.getBoundingClientRect();
    const sizes = [...small.map((v) => v.full), ...idle.map(() => ({ w: 800, h: 500 }))];
    const cell = Lib.grid(sizes, width - 14, height - 14, 10, CAPTION + 2);
    // Every tile gets the same size: as wide as its cell, and as high as the highest picture needs.
    const w = Math.floor(cell.cellW);
    const h = Math.min(Math.floor(cell.cellH), CAPTION + 2 + Math.max(...sizes.map((s) => s.h * Math.min(1, (w - 2) / s.w, (cell.cellH - CAPTION - 2) / s.h))));
    const tiles = [
      ...small.map((v) => thumb(v, { w, h })),
      ...idle.map((ws) => {
        const t = el('button', { className: 'thumb off', onclick: () => showWorkspace(ws) }, el('b', { textContent: ws.name }), saved(ws) ? `${saved(ws)} saved. Click to start.` : 'Nothing is running here yet. Click to open it.');
        Object.assign(t.style, { width: w + 'px', height: h + 'px' });
        return t;
      }),
    ];
    stage.append(el('div', { className: 'overview' }, ...(tiles.length ? tiles : [el('div', { className: 'empty', textContent: 'No project is open yet. Choose one at the top left.' })])));
  } else {
    // A tall pane would fill the strip, so its picture is at most 150 high.
    const tiles = small.map((v) => thumb(v, { w: STRIP_TILE + 2, h: Math.min(150, v.full.h * STRIP_TILE / v.full.w) + CAPTION + 2 }));
    // Left alone when nothing changed, because taking a terminal out of the page and back resets its scroll position.
    if (tiles.length !== strip.children.length || tiles.some((t, i) => t !== strip.children[i])) strip.replaceChildren(...tiles);
    strip.hidden = !small.length;
    if (!active) stage.append(el('div', { className: 'empty', textContent: 'Choose a project at the top left, or make a new one.' }));
  }
  old.forEach((n) => n.remove());
  const press = (button, on, title) => {
    if (!button) return;
    button.setAttribute('aria-pressed', on);
    button.title = title;
    button.setAttribute('aria-label', title);
  };
  for (const [id, v] of views) {
    v.el.classList.toggle('hidden', !inMain.has(id) && !small.includes(v));
    press(v.el.querySelector('.fill'), solo, solo ? 'Show all open projects side by side (Ctrl+Shift+F)' : 'Fill the window with this project (Ctrl+Shift+F)');
    const model = !!modelOf(v);
    press(v.el.querySelector('.cad'), model, `${model ? 'Close' : 'Show'} the 3D models and artifacts of this terminal`);
  }
  save();
}

// A small live copy of a terminal in a tile of the given size. A click zooms it in.
function thumb(v, box) {
  if (!v.thumb) {
    v.thumb = el('div', { className: 'thumb', tabIndex: 0, onclick: () => zoom(v) },
      el('div', { className: 'cap' }, el('b', {}), el('span', { className: 'kind' }), el('span', { className: 'status' }), el('span', { className: 'msg' })),
      el('div', { className: 'mini', inert: true }));
    v.thumb.setAttribute('role', 'button');
    v.thumb.onkeydown = (e) => {
      if (e.key === 'Enter' || e.key === ' ') zoom(v);
    };
  }
  const mini = v.thumb.lastChild;
  if (v.el.parentNode !== mini) mini.append(v.el);
  const { w, h } = v.full;
  const k = Math.min(1, (box.w - 2) / w, (box.h - CAPTION - 2) / h);
  Object.assign(v.thumb.style, { width: box.w + 'px', height: box.h + 'px' });
  Object.assign(v.el.style, { left: '0', top: '0', width: w + 'px', height: h + 'px', transform: `scale(${k})` });
  Object.assign(mini.style, { width: w * k + 'px', height: h * k + 'px' });
  caption(v);
  return v.thumb;
}

function caption(v) {
  const [name, kind, status, message] = v.thumb.firstChild.children;
  name.textContent = projectName(v);
  mark(kind, v.pane.kind).textContent = who(v);
  status.textContent = STATES[v.state] || '';
  status.dataset.state = v.state || '';
  // The agent's latest message, so the view of all terminals says what each one is doing.
  message.textContent = v.state ? v.message || '' : '';
  v.thumb.title = [projectName(v), who(v), status.textContent, message.textContent].filter(Boolean).join(', ');
  v.thumb.classList.toggle('unread', !!v.unread);
  v.thumb.dataset.state = v.state || '';
  v.thumb.setAttribute('aria-label', `Zoom in on ${who(v)} in ${projectName(v)}`);
}

function zoom(v) {
  v.ws.focus = v.pane.id;
  showWorkspace(v.ws);
}

function toggleOverview() {
  if (overview) return showWorkspace(active);
  overview = true;
  views.forEach((v) => v.stopListening?.());
  layout();
  stage.querySelector('.thumb')?.focus();
}

function createBar({ node, dir, x, y, area }) {
  const row = dir === 'row';
  const bar = el('div', { className: `bar ${dir}` });
  Object.assign(bar.style, { left: x * 100 + '%', top: y * 100 + '%', [row ? 'height' : 'width']: (row ? area.h : area.w) * 100 + '%' });
  bar.onpointerdown = (down) => {
    bar.setPointerCapture(down.pointerId);
    document.body.classList.add('dragging');
    let ratio = node.ratio;
    bar.onpointermove = (e) => {
      const s = stage.getBoundingClientRect();
      const at = row ? ((e.clientX - s.left) / s.width - area.x) / area.w : ((e.clientY - s.top) / s.height - area.y) / area.h;
      ratio = Math.min(0.9, Math.max(0.1, at));
      if (row) bar.style.left = (area.x + area.w * ratio) * 100 + '%';
      else bar.style.top = (area.y + area.h * ratio) * 100 + '%';
    };
    // Panes resize once, on release. Every resize makes the agents repaint their whole screen.
    bar.onlostpointercapture = () => {
      document.body.classList.remove('dragging');
      node.ratio = ratio;
      layout();
    };
  };
  return bar;
}

function splitPane(id, dir) {
  const { ws } = views.get(id);
  const pane = newPane();
  ws.tree = Lib.split(ws.tree, id, dir, pane);
  ws.focus = pane.id;
  showWorkspace(ws);
}

function closePane(id) {
  const v = views.get(id);
  if (isBusy(v) && !confirm(`${who(v)} is ${doing(v)}. Stop it?`)) return;
  if (v.pane.kind === 'choose' && Lib.leaves(v.ws.tree).length === 1) return closeWorkspace(v.ws); // nothing is left in the project
  const copy = Lib.copyOf(v.ws.copies?.copies, folderOf(v));
  const empty = copy && !v.pane.used && !v.pane.sessionId && ![...views.values()].some((o) => o !== v && inCopy(o, copy));
  dropPane(v);
  showWorkspace(v.ws);
  // A copy whose agent was never asked anything goes with its pane. Any other stays in the list of tasks, with its work.
  if (empty) cmux.removeCopy(v.ws.cwd, copy.dir, false).then(() => readCopies(v.ws), () => {});
}
// Takes a pane out of its project. A project without panes gets a start screen.
function dropPane(v) {
  const at = Lib.leaves(v.ws.tree).findIndex((p) => p.id === v.pane.id);
  destroyView(v);
  v.ws.tree = Lib.remove(v.ws.tree, v.pane.id) || newPane();
  v.ws.focus = Lib.leaves(v.ws.tree)[Math.max(0, at - 1)].id; // the pane before it, which is mostly the one it was split from
}

function focusPane(id) {
  const v = views.get(id);
  v.ws.focus = id;
  if (overview || !shown().includes(v.ws)) return showWorkspace(v.ws);
  if (v.ws !== active) {
    // Another project that is already on screen. Nothing moves.
    active = v.ws;
    layout();
    renderSidebar();
  }
  for (const other of views.values()) {
    other.el.classList.toggle('focused', other === v);
    if (other !== v) other.stopListening?.(); // What is said now is not meant for it.
  }
  // A control of this pane that was just clicked, such as its model list, keeps the focus.
  if (!v.el.contains(document.activeElement)) (v.term || v.el.querySelector('.chooser button, .browser input'))?.focus();
  markRead(v);
  save();
}

// ---- status ----

function setStatus(v, { state, message, alert }) {
  v.state = state;
  if (message !== undefined) v.message = message.split('\n')[0].slice(0, 200);
  if (state === 'working' || state === 'needs') v.since ??= Date.now(); // an answer to a question goes on with the same task
  else delete v.since;
  // The pane stops asking about its last work once its agent has new work. Claude reports that. Codex and Antigravity report only the end of a turn.
  if (v.asks && (alert || (state && v.pane.kind === 'claude'))) v.asks();
  const { task } = v.pane;
  const now = v.asks ? task : Lib.task(state, message && v.message, task);
  if (now?.state !== task?.state || now?.text !== task?.text) {
    v.pane.task = now;
    saveNow(); // At once, because a crash or a shutdown gives no time for it.
  }
  const seen = document.hasFocus() && v === focusedView();
  if (alert && !seen) {
    v.unread = true;
    cmux.notify(v.pane.id, `${who(v)} in ${projectName(v)}`, v.message || STATES[state]);
  }
  if (state === 'working') v.unread = false;
  renderStatus(v);
}

function renderStatus(v) {
  const s = v.el.querySelector('.status');
  s.textContent = STATES[v.state] || '';
  s.dataset.state = v.state || '';
  s.title = v.message || '';
  v.el.classList.toggle('unread', !!v.unread);
  v.el.dataset.state = v.state || ''; // draws the ring around an agent that asks something
  if (v.thumb) caption(v);
  renderSidebar();
}

function markRead(v) {
  if (!v.unread) return;
  v.unread = false;
  renderStatus(v);
}

// Every agent that asks something, and those with news that was not looked at. The pane the user is in needs no jump.
const waiting = () => [...views.values()].filter((v) => (v.unread || (isAgent(v) && v.state === 'needs')) && (overview || v !== focusedView() || v.unread));

function nextUnread() {
  const order = ['needs', 'done'];
  const v = waiting().sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state))[0];
  if (v) focusPane(v.pane.id);
}

// ---- panes ----

function createView(ws, pane) {
  const button = (name, title, fn) => {
    const b = el('button', { title, onclick: fn }, icon(name));
    b.setAttribute('aria-label', title);
    return b;
  };
  const body = el('div', { className: 'body' });
  const fillButton = button('fill', '', () => {
    toggleSolo(ws); // layout() names it
    views.get(pane.id)?.term?.focus();
  });
  fillButton.className = 'fill';
  const root = el('section', { className: 'pane' },
    el('header', { ondblclick: (e) => e.target.closest('button, select') || toggleSolo(ws) },
      mark(el('span', { className: 'title', textContent: LABELS[pane.kind] || 'New pane' }), pane.kind),
      el('span', { className: 'status' }),
      fillButton,
      button('right', 'Split right (Ctrl+Shift+D)', () => splitPane(pane.id, 'row')),
      button('down', 'Split down (Ctrl+Shift+E)', () => splitPane(pane.id, 'col')),
      button('close', 'Close pane (Ctrl+Shift+W)', () => closePane(pane.id))),
    body);
  const v = { pane, ws, el: root, body };
  views.set(pane.id, v);
  root.addEventListener('focusin', () => {
    if (active?.focus !== pane.id) focusPane(pane.id);
    else markRead(v);
  });
  // A click on a part that takes no keyboard focus, such as the title bar or the start screen's heading, still selects the pane.
  root.addEventListener('mousedown', (e) => {
    if (e.target.closest('button, select, input, textarea, .term, webview, iframe')) return;
    e.preventDefault();
    focusPane(pane.id);
  });
  stage.append(root);
  return v;
}

function fill(v) {
  if (v.pane.kind === 'choose') chooser(v);
  else if (v.pane.kind === 'browser') browser(v);
  else if (v.pane.kind === 'model') model(v);
  else terminal(v);
}

function destroyView(v) {
  views.delete(v.pane.id);
  v.stopListening?.(); // a Speak box of this pane lets go of the microphone
  v.observer?.disconnect();
  clearTimeout(v.fitTimer);
  clearTimeout(v.quietTimer);
  clearInterval(v.blankTimer);
  clearTimeout(v.poll);
  if (v.onMessage) removeEventListener('message', v.onMessage);
  if (v.term) {
    cmux.kill(v.pane.id);
    v.term.dispose();
  }
  v.el.remove();
  v.thumb?.remove();
}

function chooser(v) {
  // The number keys, in this order. An "earlier session" choice starts the agent on its own list of past sessions.
  const kinds = [...AGENTS, 'shell', 'browser', ...AGENTS.map((a) => `${a}:resume`), 'model'];
  const makers = { claude: 'Claude Code, by Anthropic', codex: 'Codex, by OpenAI', gemini: 'Antigravity, by Google' };
  const where = whereToWork(v);
  const problem = el('p', {});
  problem.setAttribute('role', 'alert');
  let starting = false;
  const start = async (choice) => {
    if (starting || v.pane.kind !== 'choose') return; // A second key press while the first choice is starting.
    const [kind, resume] = choice.split(':');
    // A new copy has no earlier sessions, and a web page, a 3D model or an artifact needs none.
    if (where && [...AGENTS, 'shell'].includes(kind) && !(resume && where.fresh?.())) {
      starting = true;
      problem.textContent = where.fresh?.() ? 'Making the copy' : '';
      try {
        await where.settle(kind);
      } catch (err) {
        problem.textContent = `No copy was made. ${reason(err)}`;
        starting = false;
        return;
      }
      if (views.get(v.pane.id) !== v) return; // closed meanwhile
    }
    if (resume) v.pane.resume = true;
    v.pane.kind = kind;
    v.ws.focus = v.pane.id;
    destroyView(v);
    showWorkspace(v.ws);
  };
  const choice = (kind, className, ...children) =>
    el('button', { className, onclick: () => start(kind) }, ...children, el('kbd', { textContent: kinds.indexOf(kind) + 1 }));
  const box = el('div', { className: 'chooser' },
    el('h2', { textContent: 'What should run in this pane?' }),
    el('p', { textContent: `It starts in the ${v.ws.name} project.` }),
    ...(where ? [where.node] : []),
    problem,
    el('div', { className: 'agents' }, ...AGENTS.map((a) => el('div', { className: 'agent' },
      choice(a, 'start', mark(el('b', { textContent: LABELS[a] }), a), el('small', { textContent: makers[a] })),
      choice(`${a}:resume`, 'again', 'Pick up an earlier session')))),
    el('div', { className: 'others' }, ...['shell', 'browser', 'model'].map((kind) => choice(kind, '', LABELS[kind]))));
  box.onkeydown = (e) => {
    if (e.target.type === 'text') return; // a digit in the name of a copy
    const kind = !e.ctrlKey && !e.altKey && kinds[Lib.key(e) - 1];
    if (!kind) return;
    e.preventDefault(); // The digit would be typed into the pane that opens.
    start(kind);
  };
  v.body.append(box);
}

// A web page in a pane. The title bar says why a page did not open.
function webPage(v) {
  const web = document.createElement('webview');
  const status = v.el.querySelector('.status');
  web.addEventListener('did-fail-load', (e) => {
    if (e.isMainFrame && e.errorCode !== -3) status.textContent = Lib.pageError(e.errorDescription, e.validatedURL);
  });
  web.addEventListener('did-start-loading', () => (status.textContent = ''));
  return web;
}

function browser(v) {
  const input = el('input', { type: 'text', placeholder: 'Address or search', value: v.pane.url || '' });
  input.setAttribute('aria-label', 'Address');
  const web = webPage(v);
  const nav = (text, label, fn) => {
    const b = el('button', { type: 'button', textContent: text, title: label, onclick: fn });
    b.setAttribute('aria-label', label);
    return b;
  };
  const form = el('form', {},
    nav('←', 'Back', () => web.src && web.goBack()),
    nav('→', 'Forward', () => web.src && web.goForward()),
    nav('↻', 'Reload', () => web.src && web.reload()),
    input);
  form.onsubmit = (e) => {
    e.preventDefault();
    web.src = Lib.parseUrl(input.value);
  };
  const moved = (e) => {
    if (e.isMainFrame === false) return;
    input.value = v.pane.url = e.url;
    save();
  };
  web.addEventListener('did-navigate', moved);
  web.addEventListener('did-navigate-in-page', moved);
  if (v.pane.url) web.src = v.pane.url;
  v.body.append(el('div', { className: 'browser' }, form, web));
}

// Shows what the agents made: 3D models on one tab, and on the other artifacts, which are web pages, pictures, PDFs and pages on claude.ai.
// With nothing picked it follows the newest one, so it shows what the agent of its terminal just made. pane.of is that terminal.
function model(v) {
  const { pane, ws } = v;
  const status = v.el.querySelector('.status');
  const frame = el('iframe', { title: '3D model', hidden: true });
  const web = webPage(v);
  web.hidden = true;
  let ready = false; // the 3D viewer has started
  let loaded = false; // the web view can reload its page
  let files = [];
  let newest; // what the pane follows
  let shown = {}; // the work on screen
  let held = ''; // the work that someone is writing a change for. It stays on screen meanwhile.
  // The terminal this pane belongs to can be moved to another project, and this pane goes with it.
  const folder = () => folderOf(views.get(pane.of) || v);
  const agent = () => [views.get(pane.of), ...views.values()].find((o) => o && o.ws === ws && isAgent(o));
  const pick = (file) => {
    if (file && file !== newest?.file) pane.file = file;
    else delete pane.file;
    held = '';
    save();
    v.refresh();
  };
  const button = (text, title, onclick) => {
    const b = el('button', { type: 'button', textContent: text, title, onclick });
    b.setAttribute('aria-label', title);
    return b;
  };
  const tabs = { model: '3D', page: 'Artifacts' };
  const tab = (kind) => el('button', { type: 'button', onclick: () => {
    pane.tab = kind;
    pick();
  } });
  const tabButtons = { model: tab('model'), page: tab('page') };
  const inTab = () => files.filter((f) => f.kind === (pane.tab || shown.kind));
  const step = (by) => () => pick(inTab()[inTab().findIndex((f) => f.file === shown.file) + by]?.file);
  const older = button('\u2190', 'Older', step(1));
  const newer = button('\u2192', 'Newer', step(-1));
  const select = el('select', { onchange: () => {
    pick(select.value);
    select.blur();
  } });
  select.setAttribute('aria-label', 'What to show');
  const open = button('Open', 'Show it on the whole screen', () => (document.fullscreenElement ? document.exitFullscreen() : box.requestFullscreen()));
  const wish = el('input', { type: 'text', oninput: () => (held = wish.value ? shown.file : '') });
  const send = el('button', { className: 'send' });
  const change = el('form', { className: 'change', onsubmit: (e) => {
    e.preventDefault();
    const o = agent();
    const words = wish.value.trim();
    if (!o || !words || !shown.file) return;
    // Enter would answer the question on its screen.
    if (o.state === 'needs') return (status.textContent = `${who(o)} waits for your answer first`);
    ask(o, `In ${shown.file}: ${words}`);
    wish.value = held = '';
    status.textContent = `Sent to ${who(o)}`;
  } }, wish, send);
  const box = el('div', { className: 'model' },
    el('div', { className: 'tools' }, tabButtons.model, tabButtons.page, older, newer, select, open),
    frame, web, change);
  box.onfullscreenchange = () => {
    const full = document.fullscreenElement === box;
    open.textContent = full ? 'Close' : 'Open';
    open.title = full ? 'Back to cmux (Esc)' : 'Show it on the whole screen';
    open.setAttribute('aria-label', open.title);
  };

  const show = async (work) => {
    if (work.file === shown.file && work.changed === shown.changed) return;
    const again = work.file === shown.file;
    frame.hidden = work.kind !== 'model';
    web.hidden = !frame.hidden;
    if (work.kind === 'page') {
      shown = work;
      if (again && loaded) web.reload(); // keeps the place on the page
      else web.src = work.url;
    } else if (!frame.hasAttribute('src')) frame.src = 'viewer.html'; // It says when it is ready.
    else if (ready) {
      const { data, changed } = await cmux.readModel(work.file);
      shown = { ...work, changed };
      frame.contentWindow.postMessage({ name: work.file, data: data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength), keepView: again }, '*');
    }
  };
  v.refresh = async () => {
    const wanted = pane.file || held || '';
    const at = folder();
    const made = [...views.values()].filter((o) => o.ws === ws && o.pane.made && folderOf(o) === at).flatMap((o) => o.pane.made.map((m) => ({ ...m, by: o.pane.id })));
    try {
      const found = await cmux.works(at, made.sort((a, b) => b.at - a.at), wanted);
      if (views.get(pane.id) !== v || wanted !== (pane.file || held || '')) return; // Something else was picked meanwhile.
      files = found.files;
      if (pane.file && found.picked) pane.file = found.picked.file;
      if (pane.tab && found.picked) pane.tab = found.picked.kind; // a link in the terminal can open the other tab
      // Another terminal's work is listed, and followed only when there is nothing else.
      const inKind = files.filter((f) => !pane.tab || f.kind === pane.tab);
      newest = inKind.find((f) => !pane.of || !f.by || f.by === pane.of) || inKind[0];
      const work = wanted ? found.picked : newest;
      const kind = work?.kind || pane.tab || shown.kind;
      for (const [k, b] of Object.entries(tabButtons)) {
        b.textContent = `${tabs[k]} ${files.filter((f) => f.kind === k).length}`;
        b.setAttribute('aria-pressed', k === kind);
      }
      const list = files.filter((f) => f.kind === kind);
      const place = list.findIndex((f) => f.file === work?.file);
      older.disabled = place < 0 || place === list.length - 1;
      newer.disabled = place < 1;
      if (document.activeElement !== select) {
        select.replaceChildren(
          el('option', { value: '', textContent: newest ? `Newest: ${newest.name}` : 'Nothing yet', selected: !pane.file }),
          ...(pane.file && !work ? [el('option', { value: pane.file, textContent: pane.file, selected: true })] : []),
          ...list.map((f) => el('option', { value: f.file, textContent: `${f.name}, ${Lib.since(f.changed)}`, selected: f.file === pane.file })));
      }
      const o = agent();
      change.hidden = !o || !work;
      if (!change.hidden) {
        wish.placeholder = `What should change in ${work.name}?`;
        wish.setAttribute('aria-label', wish.placeholder);
        send.textContent = `Ask ${who(o)}`;
      }
      if (work) return await show(work);
      frame.hidden = web.hidden = true;
      shown = {};
      status.textContent = pane.file ? `${pane.file} is gone` : kind === 'page' ? 'No web page, picture or PDF in this project yet' : kind ? 'No 3D model files in this project yet' : 'Nothing to show in this project yet';
    } catch (err) {
      status.textContent = reason(err);
    }
  };
  web.addEventListener('dom-ready', () => (loaded = true));
  v.onMessage = (e) => {
    if (e.source !== frame.contentWindow) return;
    if (e.data.ready) {
      ready = true;
      v.refresh();
    } else if (e.data.model === shown.file) {
      const { error, triangles, size } = e.data;
      status.textContent = error || `${triangles.toLocaleString()} triangles, ${size.join(' \u00D7 ')}`;
    }
  };
  addEventListener('message', v.onMessage);
  // shortcut: looks through the folder every 3 seconds instead of watching it, and less often when that takes long, as with thousands of pictures. Switch to fs.watch if this shows in CPU use.
  const watch = async () => {
    const from = performance.now();
    if (!v.el.classList.contains('hidden')) await v.refresh();
    if (views.get(pane.id) === v) v.poll = setTimeout(watch, Math.max(3000, 20 * (performance.now() - from)));
  };
  v.body.append(box);
  watch();
}

// A wide pane gets the 3D models and artifacts beside it. A narrow or high one gets them below, so the terminal keeps its width.
const modelSide = (v) => (v.el.clientWidth > v.el.clientHeight * 1.3 ? 'row' : 'col');
// Each terminal has its own pane for what its agent makes.
const modelOf = (v) => Lib.leaves(v.ws.tree).find((p) => p.kind === 'model' && p.of === v.pane.id);
function openModel(v, file) {
  const pane = { ...newPane(), kind: 'model', of: v.pane.id, cwd: v.pane.cwd, file };
  v.ws.tree = Lib.split(v.ws.tree, v.pane.id, modelSide(v), pane);
  v.el.querySelector('.cad').classList.remove('new');
  return pane;
}
// The 3D button: the pane opens next to this terminal, and a second click closes it.
function toggleModel(v) {
  const open = modelOf(v);
  if (open) closePane(open.id);
  else openModel(v);
  v.ws.focus = v.pane.id;
  showWorkspace(v.ws);
}
// Shows a file or an artifact that the terminal's output named.
function showWork(v, file) {
  const open = modelOf(v);
  if (open) {
    open.file = file;
    views.get(open.id).refresh();
  }
  v.ws.focus = (open || openModel(v, file)).id;
  showWorkspace(v.ws);
}

function terminal(v) {
  const { pane, ws } = v;
  const agent = pane.kind === 'shell' ? null : pane.kind;
  const box = el('div', { className: 'term' });
  v.body.append(box);
  const openLink = (e, url) => {
    const artifact = url.match(Lib.ARTIFACT)?.[0];
    if (e.ctrlKey) cmux.openExternal(url);
    else if (artifact) showWork(v, artifact);
  };
  const term = (v.term = new Terminal({
    fontFamily: '"Cascadia Mono", Consolas, monospace',
    fontSize: 13,
    scrollback: 5000,
    windowsPty: { backend: 'conpty', buildNumber: env.build },
    linkHandler: { activate: openLink },
    screenReaderMode: env.screenReader,
    theme: { background: css('--pane'), foreground: css('--text'), selectionBackground: '#34507a', red: '#ff7b72', blue: '#62a0ff', magenta: '#c99bff', brightBlack: '#8b97a8' },
  }));
  v.fit = new FitAddon.FitAddon();
  term.loadAddon(v.fit);
  term.loadAddon(new WebLinksAddon.WebLinksAddon(openLink));
  // The name of a model, web page, picture or PDF in the output is a link. A click shows it beside this pane. The project's own path may have spaces.
  const works = Lib.workPaths(folderOf(v));
  term.registerLinkProvider({
    provideLinks(y, done) {
      const buffer = term.buffer.active;
      let first = y - 1;
      while (buffer.getLine(first)?.isWrapped) first--;
      let text = ''; // the whole line, also when it goes on in the next rows
      for (let i = first; i === first || buffer.getLine(i)?.isWrapped; i++) text += buffer.getLine(i)?.translateToString() || '';
      const cell = (i) => ({ x: (i % term.cols) + 1, y: first + 1 + Math.floor(i / term.cols) });
      done([...text.matchAll(works)].map((m) => ({
        text: m[0],
        range: { start: cell(m.index), end: cell(m.index + m[0].length - 1) },
        activate: () => showWork(v, m[0]),
      })));
    },
  });
  term.open(box);
  const fit = () => {
    term.options.fontSize = Lib.fontSize(box.clientWidth);
    v.fit.fit();
  };
  fit();

  term.onData((data) => {
    cmux.write(pane.id, data);
    if (!isAgent(v)) return;
    if (data === '\r') {
      pane.used = true; // A restart with another model then goes on with this conversation.
      v.sent = Date.now();
    }
    if (agent === 'claude') {
      // Claude sends no event when a turn is interrupted.
      if (data === '\x1b' && isBusy(v)) setStatus(v, { state: null });
    } else if (data === '\r') setStatus(v, { state: 'working' });
  });
  term.buffer.onBufferChange((buffer) => buffer.type === 'alternate' && repairBlankStart(v));
  term.onResize(({ cols, rows }) => cmux.resize(pane.id, cols, rows));
  term.attachCustomKeyEventHandler((e) => terminalKey(v, e));

  const alert = (message) => {
    // Claude reports through its hooks, so a second signal would only be a duplicate.
    if (isAgent(v) && agent !== 'claude') setStatus(v, { state: Lib.noticeState(message), message, alert: true });
  };
  for (const code of [9, 99, 777]) {
    term.parser.registerOscHandler(code, (data) => {
      const message = Lib.oscMessage(code, data);
      if (message) alert(message);
      return true;
    });
  }
  term.onBell(() => v.state === 'working' && alert('Waiting for you'));
  term.parser.registerOscHandler(7770, () => {
    ended(v, `${agentName(v)} has ended. This is a plain terminal now.`);
    return true;
  });

  v.observer = new ResizeObserver(() => {
    clearTimeout(v.fitTimer);
    v.fitTimer = setTimeout(() => box.clientWidth > 40 && box.clientHeight > 20 && fit(), 80);
  });
  v.observer.observe(box);

  // The first start in this window goes on with the conversation the pane had when the last window closed.
  // One that was picked from the agent's own list need not be the newest, so that pane shows its list again.
  v.cont ??= !!pane.used && !pane.resume;
  // A new conversation, so a restart of this pane must not go on with an older one.
  if (!v.cont && !pane.sessionId) delete pane.used;
  v.running = true;
  v.started = Date.now(); // A Codex or Antigravity session written to from now on is this pane's.
  renderSidebar(); // It is one more line under its project.
  if (agent && agent !== 'claude') readProgress(); // which session is this pane's shows only in the agent's records
  const speak = el('button', { title: 'Say or type a prompt in a box (Ctrl+Shift+M)', onclick: () => compose(v) }, icon('mic'), 'Speak');
  speak.setAttribute('aria-label', speak.title);
  v.el.querySelector('.status').after(speak);
  speak.after(el('button', { className: 'cad', onclick: () => {
    toggleModel(v); // layout() names it
    term.focus();
  } }, '3D', el('span', { textContent: '+ artifacts' })));
  if (agent) {
    if (!pane.number) {
      const taken = Lib.leaves(ws.tree).filter((p) => p.kind === agent).map((p) => p.number);
      for (pane.number = 1; taken.includes(pane.number); ) pane.number++;
    }
    const title = v.el.querySelector('.title');
    title.textContent = agentName(v) + (fullAccess ? ' (full access)' : '');
    title.title = fullAccess ? 'Full access: it changes files and runs commands without asking' : '';
    title.classList.toggle('full', fullAccess);
  }
  if (agent) modelPicker(v);
  const going = goOn.delete(pane.id) && !!pane.sessionId;
  if (going && agent !== 'claude') setStatus(v, { state: 'working' }); // Claude reports it.
  if (agent && pane.task && !going) {
    askToContinue(v);
    fit(); // The line takes room, and the agent starts at the size that is left.
  }
  const folder = folderOf(v);
  const where = pane.copy
    ? el('button', { className: 'where', title: `${folder}\nIts own copy of ${ws.name}. Click to see its changes and add them to the project`, onclick: () => showCopy(ws, folder) }, icon('branch'), el('span', { textContent: pane.copy }))
    : el('button', { className: 'where', title: `${folder}\nChoose another project for this terminal`, onclick: () => addWorkspace(v) }, icon('folder'), el('span', { textContent: folderName(folder) }));
  where.setAttribute('aria-label', pane.copy ? `Works in the copy ${pane.copy}. Show its changes` : `Project of this terminal: ${folderName(folder)}. Choose another`);
  v.el.querySelector('.title').after(where);
  // "Go on with the newest conversation in this folder" can mean another pane's. Then the agent shows its list, and the user picks.
  // Also one in a project that was not on screen yet.
  const twin = workspaces.some((w) => Lib.leaves(w.tree).some((p) => p.id !== pane.id && p.kind === agent && (p.cwd || w.cwd).toLowerCase() === folder.toLowerCase()));
  cmux
    .spawn({ id: pane.id, agent, sessionId: pane.sessionId, resume: pane.resume || (v.cont && twin), cont: v.cont && !twin, model: pane.model, goOn: going, fullAccess, cwd: folder, cols: term.cols, rows: term.rows })
    .catch((err) => {
      term.write(`${reason(err)}\r\n${pane.copy ? 'Click the name of the copy' : 'Click the folder'} in the title bar to go on somewhere else.\r\n`);
      ended(v, `${agentName(v)} did not start.`);
    });
}

// The agent's own model list, in the pane's title bar. Picking one restarts the agent with it.
function modelPicker(v) {
  const { pane, ws } = v;
  const pick = el('select', { className: 'pick', title: 'Model' });
  pick.setAttribute('aria-label', `${LABELS[pane.kind]} model`);
  const options = (models) => {
    const known = !pane.model || models.some((m) => m.id === pane.model) ? models : [{ id: pane.model, name: pane.model }, ...models];
    const usual = models.find((m) => m.preferred);
    pick.replaceChildren(
      el('option', { value: '', textContent: usual ? `${usual.name} (default)` : 'Default model' }),
      // Each agent lists its newest model first, so that one is marked.
      ...known.map((m) => el('option', { value: m.id, textContent: m === models[0] ? `${m.name} (newest)` : m.name, selected: m.id === pane.model })));
  };
  options([]);
  cmux.agentModels(pane.kind).then(options, () => {});
  pick.onchange = () => {
    if (isBusy(v) && !confirm(`${LABELS[pane.kind]} is ${doing(v)}. Restart it with the other model?`)) {
      pick.value = pane.model || '';
      return;
    }
    if (pick.value) pane.model = pick.value;
    else delete pane.model;
    restart(v, !!pane.used);
  };
  v.el.querySelector('.title').after(pick);
}

// Claude Code on Windows sometimes starts with an empty full screen view, and only a resize repairs it.
function repairBlankStart(v) {
  let checks = 10;
  clearInterval(v.blankTimer);
  v.blankTimer = setInterval(() => {
    const { active: buffer } = v.term.buffer;
    if (buffer.type !== 'alternate' || checks-- === 0) return clearInterval(v.blankTimer);
    for (let i = 0; i < v.term.rows; i++) if (buffer.getLine(i)?.translateToString(true).trim()) return;
    cmux.resize(v.pane.id, v.term.cols, v.term.rows - 1);
    setTimeout(() => cmux.resize(v.pane.id, v.term.cols, v.term.rows), 150);
  }, 1500);
}

// ---- keyboard ----

// F6 goes from the sidebar to the tasks, to the terminal and back. Tab stays in a terminal, because its program uses it.
function nextRegion() {
  const regions = [document.getElementById('sidebar'), document.getElementById('tree'), stage].filter((r) => !r.hidden);
  const next = regions[(regions.findIndex((r) => r.contains(document.activeElement)) + 1) % regions.length];
  if (next === stage && !overview && active) return focusPane(active.focus);
  [...next.querySelectorAll('[aria-current="true"], button, .thumb')].find((b) => !b.disabled && b.offsetWidth)?.focus();
}

function appShortcut(e) {
  // Lib.key follows the keyboard layout, and lower case makes Caps Lock irrelevant.
  const key = Lib.key(e);
  if (key === 'escape' && overview && !document.querySelector('dialog[open]')) return toggleOverview;
  if (key === 'f6' && !e.ctrlKey && !e.altKey) return nextRegion;
  if (e.ctrlKey && e.shiftKey && !e.altKey) {
    if (key === 'n') return () => addWorkspace();
    if (key === 'u') return nextUnread;
    if (key === 'a') return toggleOverview;
    if (key === 'b') return toggleSidebar;
    if (key === 'p') return toggleTree;
    if (key === 'f') return () => toggleSolo();
    if (!active) return;
    // A held key would close or split one pane after the other. Behind a panel, or in the view of all terminals, it is not clear which pane is meant.
    if ('dewm'.includes(key) && (e.repeat || overview || document.querySelector('dialog[open]'))) return () => {};
    if (key === 'd') return () => splitPane(active.focus, 'row');
    if (key === 'e') return () => splitPane(active.focus, 'col');
    if (key === 'w') return () => closePane(active.focus);
    if (key === 'm') return () => compose(focusedView());
  } else if (e.ctrlKey && e.altKey && active && e.key.startsWith('Arrow')) {
    const id = Lib.neighbour(null, active.focus, e.key, placed); // also into the project next to this one
    return () => id && focusPane(id);
  } else if (e.ctrlKey && !e.altKey && workspaces[key - 1]) {
    return () => showWorkspace(workspaces[key - 1]);
  }
}

document.addEventListener('keydown', (e) => {
  const run = appShortcut(e);
  if (!run) return;
  e.preventDefault();
  e.stopPropagation();
  run();
}, true);

// Returning false keeps the key from xterm. preventDefault also stops the browser's own paste event.
function terminalKey(v, e) {
  const key = Lib.key(e);
  const take = (fn) => {
    e.preventDefault();
    if (e.type === 'keydown') fn();
    return false;
  };
  if (e.ctrlKey && !e.altKey && key === 'v') return take(() => paste(v));
  if (e.ctrlKey && !e.altKey && key === 'c' && (e.shiftKey || v.term.hasSelection())) {
    return take(() => {
      if (v.term.hasSelection()) cmux.copy(v.term.getSelection());
      v.term.clearSelection();
    });
  }
  // Claude, Codex and Antigravity all read Ctrl+J as "new line".
  if (key === 'enter' && (e.shiftKey || e.ctrlKey) && isAgent(v)) return take(() => cmux.write(v.pane.id, '\n'));
  return true;
}

async function paste(v) {
  const { text, image } = await cmux.paste();
  if (text) v.term.paste(text);
  else if (image && v.pane.kind === 'claude') cmux.write(v.pane.id, '\x1bv'); // Alt+V reads the image itself
}

// ---- events from the main process ----

cmux.onData((id, data) => {
  const v = views.get(id);
  if (!v?.term) return cmux.ack(id, data.length);
  v.term.write(data, () => cmux.ack(id, data.length));
  if (v.pane.kind !== 'claude' && v.state === 'working') {
    // Codex and Antigravity animate while they work, so silence means the turn is over.
    clearTimeout(v.quietTimer);
    v.quietTimer = setTimeout(() => v.state === 'working' && setStatus(v, { state: null }), 6000);
  }
});
cmux.onExit((id) => {
  const v = views.get(id);
  if (!v?.term) return;
  ended(v, `${agentName(v)} has ended.`);
});
cmux.onHook((id, ev) => {
  const v = views.get(id);
  if (!v) return;
  if (ev.hook_event_name === 'UserPromptSubmit' && v.pane.sessionId !== ev.session_id) {
    // Saved only now, because a session without a prompt cannot be resumed.
    v.pane.sessionId = ev.session_id;
    save();
  }
  if (ev.made) {
    v.pane.made = [{ ...ev.made, at: Date.now() }, ...(v.pane.made || []).filter((m) => m.file !== ev.made.file)].slice(0, 20);
    save();
    const open = modelOf(v);
    if (open) views.get(open.id)?.refresh();
    else {
      const cad = v.el.querySelector('.cad');
      cad.classList.add('new');
      cad.title = `Show ${ev.made.title || ev.made.file}, which ${agentName(v)} just made`;
      cad.setAttribute('aria-label', cad.title);
    }
  }
  const status = Lib.claudeStatus(ev, v.state);
  if (status) setStatus(v, status);
});
cmux.onFocusPane((id) => views.has(id) && focusPane(id));
cmux.onEscape(() => document.fullscreenElement && document.exitFullscreen());

window.addEventListener('focus', () => {
  const v = focusedView();
  if (v) markRead(v);
  syncProjects(true);
});
window.addEventListener('beforeunload', saveNow);
document.getElementById('new-workspace').onclick = () => addWorkspace(); // Without the click event, which addWorkspace would take for a terminal.
document.getElementById('new-project-button').onclick = newProject;
document.getElementById('next-unread').onclick = nextUnread;
document.getElementById('continue-all').onclick = continueAll;
document.getElementById('restart-button').onclick = () => {
  const shells = [...views.values()].some((v) => v.pane.kind === 'shell' && v.running);
  if (!shells || confirm('Restart cmux? What runs in a plain terminal, such as a dev server, is stopped and does not start again.')) restartApp();
};
cmux.onRestart(restartApp);
document.getElementById('overview').onclick = toggleOverview;
document.getElementById('hide-sidebar').onclick = toggleSidebar;
if (localStorage.getItem('sidebar') === 'hidden') toggleSidebar();
document.getElementById('tree-button').onclick = toggleTree;
document.getElementById('hide-tree').onclick = toggleTree;
for (const b of document.querySelectorAll('.filters button')) {
  b.onclick = () => {
    treeFilter = treeFilter === b.dataset.filter ? '' : b.dataset.filter; // A second click shows every session again.
    localStorage.setItem('treeFilter', JSON.stringify(treeFilter));
    renderTree();
  };
}
cmux.onProgress(showProgress);
if (localStorage.getItem('tree') === 'shown') toggleTree();
document.getElementById('skills-button').onclick = showSkills;
document.getElementById('usage-button').onclick = showUsage;
document.getElementById('help-button').onclick = () => document.getElementById('help').showModal();
new ResizeObserver(() => overview && layout()).observe(stage); // The tiles are sized to the window.
document.getElementById('full-access').onclick = toggleFullAccess;
setInterval(refreshWorkspaces, 15000);
setInterval(refreshUsage, 300000);
setInterval(syncProjects, 60000); // Seldom, because reading the records holds up the terminals for about a tenth of a second.

(async () => {
  env = await cmux.init();
  if (env.lost) alert(`The list of open projects could not be read, so cmux starts without them. The old file is kept as ${env.lost}`);
  fullAccess = env.state?.fullAccess === true;
  solo = env.state?.solo === true;
  renderFullAccess();
  workspaces = (env.state?.workspaces || []).map((w) => ({ ...w, branch: '' }));
  // After a restart that was asked for, the agents that were at work go on. The mark counts for this one start.
  for (const pane of workspaces.flatMap((ws) => Lib.leaves(ws.tree))) {
    if (!pane.task?.go) continue;
    delete pane.task.go;
    goOn.add(pane.id);
  }
  showWorkspace(workspaces[env.state?.active] || workspaces[0] || null);
  if (goOn.size) startGoing();
  syncProjects();
  refreshUsage();
  if (!workspaces.length) addWorkspace(); // Nothing is open yet, so the projects are shown straight away.
})();
