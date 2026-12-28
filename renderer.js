const AGENTS = ['claude', 'codex', 'gemini'];
const LABELS = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini', shell: 'Terminal', browser: 'Browser', model: '3D model' };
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
const busyCount = () => [...views.values()].filter((v) => isAgent(v) && v.state === 'working').length;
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

// The project dropdown: the folders the agents have worked in. The folder dialog is the last choice.
// A search field that hides the buttons of a list which do not match. Enter picks the first match.
function searchBox(box, label) {
  const filter = el('input', { type: 'search', placeholder: label });
  filter.setAttribute('aria-label', label);
  filter.oninput = () => {
    const q = filter.value.trim().toLowerCase();
    for (const b of box.querySelectorAll('button')) b.hidden = !b.textContent.toLowerCase().includes(q);
  };
  filter.onkeydown = (e) => e.key === 'Enter' && box.querySelector('button:not([hidden])')?.click();
  return filter;
}

// Every skill saved in Claude, which Codex and Antigravity get too. A click names the skill in the prompt of the focused terminal.
async function showSkills() {
  const box = document.getElementById('skills');
  if (box.open) return box.close();
  const skills = await cmux.skills();
  const use = (name) => {
    box.close();
    const v = focusedView();
    if (!v?.term) return;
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
  const mic = el('button', { className: 'mic', onclick: () => (ear ? rest() : wake()) }, icon('mic'));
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
    text.focus();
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
    box.remove();
    v.term.focus();
  };
  let sending = false;
  const send = async () => {
    if (sending) return;
    sending = true;
    rest(); // hands over the phrase being said
    if (pending) say('Writing your last words');
    await written;
    if (!isOpen()) return; // closed with Esc meanwhile
    const prompt = text.value.trim();
    close();
    if (!prompt) return;
    v.term.paste(prompt);
    // After the pasted words have arrived, so the agent reads Enter as "send".
    setTimeout(() => views.get(v.pane.id) === v && v.term.input('\r', true), 200);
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
  if (!folders.length && !v) return openWorkspace(await cmux.pickFolder());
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
  const search = searchBox(box, 'Search projects');
  const other = choice('Other folder', 'Any folder on this computer', cmux.pickFolder);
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
  box.replaceChildren(search, order);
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
  if (isAgent(v) && v.state === 'working' && !confirm(`${LABELS[pane.kind]} is still working. Restart it in ${folderName(folder)}?`)) return;
  pane.cwd = folder;
  delete pane.sessionId;
  delete pane.resume;
  delete pane.used;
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
  if (open.some((v) => isAgent(v) && v.state === 'working') && !confirm(`An agent is still working in ${ws.name}. Stop it?`)) return;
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
      ws.branch = await cmux.branch(ws.cwd);
      ws.pr = ws.branch ? await cmux.pr(ws.cwd, ws.branch) : null;
    }),
  ]);
  list.forEach((ws, i) => (ws.ports = ports[i]));
  renderSidebar();
}

// The running terminals of a project, one line each, under its line in the sidebar. A click goes to that terminal.
function threadList(ws) {
  const running = Lib.leaves(ws.tree).map((p) => views.get(p.id)).filter((v) => v?.running);
  return el('ul', { className: 'threads' }, ...(running.length ? running : [null]).map((v) => {
    if (!v) return el('li', { textContent: 'Nothing is running here.' });
    const status = el('span', { className: 'status', textContent: STATES[v.state] || (isAgent(v) ? 'Ready' : '') });
    status.dataset.state = v.state || '';
    const button = el('button', { title: v.message || '', onclick: () => focusPane(v.pane.id) }, mark(el('b', { textContent: LABELS[v.pane.kind] }), v.pane.kind), status);
    if (v.state && v.message) button.append(el('small', { textContent: v.message }));
    return el('li', {}, button);
  }));
}

function renderSidebar() {
  const list = document.getElementById('workspaces');
  const hadFocus = list.contains(document.activeElement);
  list.replaceChildren(
    ...workspaces.map((ws, i) => {
      const agents = Lib.leaves(ws.tree).map((p) => views.get(p.id)).filter((v) => v?.state);
      const top = ['needs', 'working', 'done'].flatMap((s) => agents.filter((v) => v.state === s))[0];
      const button = el('button', { className: 'ws', title: `${ws.cwd}${i < 9 ? `\nCtrl+${i + 1}` : ''}`, onclick: () => showWorkspace(ws) },
        el('span', { className: 'name', textContent: ws.name }));
      if (ws.branch) button.append(el('span', { className: 'meta', textContent: ws.branch }));
      if (ws.ports?.length) button.append(el('span', { className: 'meta ports', textContent: `Ports ${ws.ports.join(', ')}` }));
      if (top && !ws.unfolded) {
        const status = el('span', { className: 'status', textContent: `${LABELS[top.pane.kind]}: ${STATES[top.state]}` });
        status.dataset.state = top.state;
        button.append(status);
        if (top.message) button.append(el('span', { className: 'meta', textContent: top.message }));
      }
      button.dataset.state = top?.state || '';
      button.classList.toggle('unread', agents.some((v) => v.unread));
      button.setAttribute('aria-current', ws === active);
      const close = el('button', { className: 'ws-close', textContent: '×', onclick: () => closeWorkspace(ws) });
      close.setAttribute('aria-label', `Close workspace ${ws.name}`);
      const arrow = el('button', { className: 'ws-arrow', title: `${ws.unfolded ? 'Hide' : 'Show'} what is running in ${ws.name}`, onclick: () => {
        ws.unfolded = !ws.unfolded;
        save();
        renderSidebar();
        list.children[i].querySelector('.ws-arrow').focus(); // The list was made anew.
      } }, icon('arrow'));
      arrow.setAttribute('aria-label', arrow.title);
      arrow.setAttribute('aria-expanded', !!ws.unfolded);
      const item = el('li', {}, arrow, button, close);
      if (ws.pr) {
        const { number, state, url } = ws.pr;
        item.append(el('a', { className: 'pr', href: url, textContent: `Pull request #${number}, ${state}`, onclick: (e) => {
          e.preventDefault();
          cmux.openExternal(url);
        } }));
      }
      if (ws.unfolded) item.append(threadList(ws));
      return item;
    })
  );
  if (hadFocus) list.querySelector('[aria-current="true"]')?.focus();
  document.getElementById('next-unread').disabled = ![...views.values()].some((v) => v.unread);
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
  document.getElementById('recent').replaceChildren(...folders.map((cwd) =>
    el('li', {}, el('button', { title: `${cwd}\nOpen this project`, onclick: () => openWorkspace(cwd) }, el('b', { textContent: label(cwd) }), el('small', { textContent: Lib.ago(last(cwd)) })))));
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

function showProgress(list) {
  progress = list;
  renderTree();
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
  // The agents' records are read from the first time the tree is shown, so a window that never shows it reads none.
  reading ??= cmux.progress().then(showProgress, () => showProgress([]));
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
  let ws = workspaces.find((w) => w.cwd.toLowerCase() === s.cwd.toLowerCase());
  // The project's start screen gives way to the agent. Without one, the agent gets a pane beside the focused one.
  let pane = ws && Lib.leaves(ws.tree).find((p) => p.kind === 'choose');
  if (pane) {
    if (views.has(pane.id)) destroyView(views.get(pane.id));
  } else {
    pane = newPane();
    if (ws) ws.tree = Lib.split(ws.tree, ws.focus, 'row', pane);
    else {
      touch(s.cwd);
      workspaces.push((ws = { name: folderName(s.cwd), cwd: s.cwd, tree: pane, focus: pane.id, branch: '' }));
    }
  }
  Object.assign(pane, { kind: s.agent, sessionId: s.id });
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
  const panes = [...views.values()].filter(isAgent).map((v) => ({ id: v.pane.id, kind: v.pane.kind, cwd: v.pane.cwd || v.ws.cwd, sessionId: v.pane.sessionId, started: v.started }));
  const runs = Lib.sessionPanes(progress, panes);
  const sessions = progress.map((s) => ({ ...s, pane: runs.get(s), state: Lib.sessionState(s, views.get(runs.get(s))?.state, now), age: Lib.since(s.time, now) }));
  const projects = Lib.progressTree(sessions, workspaces.map((w) => w.cwd), treeFilter);
  // Two projects with one name also show the folder they are in.
  const names = projects.map((p) => projectDates[p.cwd]?.repo || folderName(p.cwd));
  const labels = names.map((name, i) => (names.indexOf(name) === names.lastIndexOf(name) ? name : `${name} in ${projects[i].cwd.split(/[\\/]/).filter(Boolean).slice(-2)[0]}`));
  // Without the times, which change with every line an agent writes. The rows show ages, and a list made anew under the mouse loses a click.
  const sig = JSON.stringify([projects, labels, treeFilter, treeOpen], (key, value) => (key === 'time' || key === 'started' ? undefined : value));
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
  const sessionRow = (s) => {
    const key = `${s.agent}:${s.id}`;
    const title = s.title || `${LABELS[s.agent]} session`;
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
    const open = treeOpen[key] ?? (busy(key, p.state) || !!treeFilter); // A filter is a search for its sessions, so they show.
    const dot = el('i', { className: 'dot' });
    dot.dataset.state = p.state;
    const row = el('button', { className: 'row', title: p.cwd, onclick: fold(key, open) }, icon('arrow'), dot, el('b', { textContent: labels[i] }));
    row.dataset.key = key;
    row.setAttribute('aria-expanded', open);
    if (p.state) row.append(el('span', { className: 'sr', textContent: `, ${STATES[p.state]}, ` }));
    if (p.needs) row.append(el('span', { className: 'needs', textContent: p.needs > 1 ? `${p.needs} need you` : '1 needs you' }));
    if (p.total) bar(row, p.done, p.total, labels[i]);
    const item = el('li', {}, row);
    if (open) item.append(el('ul', {}, ...(p.sessions.length ? p.sessions.map(sessionRow) : [el('li', { className: 'none', textContent: 'No sessions yet.' })])));
    return item;
  });
  // The list is made anew, so the scroll position and the keyboard's place are put back.
  const [top, focus] = [list.scrollTop, list.contains(document.activeElement) && document.activeElement.dataset.key];
  list.replaceChildren(...(rows.length ? rows : [el('li', { className: 'none', textContent: NO_SESSION[treeFilter] })]));
  list.scrollTop = top;
  if (focus) list.querySelector(`[data-key="${CSS.escape(focus)}"]`)?.focus();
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

const CAPTION = 31; // height of a tile's caption with its line, as style.css sets it
const STRIP_TILE = 224; // width of a tile's picture in the strip: the strip's 248 less its line, its padding and the tile's border

function layout() {
  document.getElementById('new-workspace').textContent = `${active ? active.name : 'Choose a project'} \u25BE`;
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
        const t = el('button', { className: 'thumb off', onclick: () => showWorkspace(ws) }, el('b', { textContent: ws.name }), 'Nothing is running here yet. Click to open it.');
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
    const model = Lib.leaves(v.ws.tree).some((p) => p.kind === 'model');
    press(v.el.querySelector('.cad'), model, model ? 'Close the 3D model of this project' : 'Show the 3D model of this project');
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
    v.thumb.onkeydown = (e) => (e.key === 'Enter' || e.key === ' ') && zoom(v);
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
  name.textContent = v.ws.name;
  mark(kind, v.pane.kind).textContent = LABELS[v.pane.kind];
  status.textContent = STATES[v.state] || '';
  status.dataset.state = v.state || '';
  // The agent's latest message, so the view of all terminals says what each one is doing.
  message.textContent = v.state ? v.message || '' : '';
  v.thumb.title = [v.ws.name, LABELS[v.pane.kind], status.textContent, message.textContent].filter(Boolean).join(', ');
  v.thumb.classList.toggle('unread', !!v.unread);
  v.thumb.setAttribute('aria-label', `Zoom in on ${LABELS[v.pane.kind]} in ${v.ws.name}`);
}

function zoom(v) {
  v.ws.focus = v.pane.id;
  showWorkspace(v.ws);
}

function toggleOverview() {
  if (overview) return showWorkspace(active);
  overview = true;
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
  if (isAgent(v) && v.state === 'working' && !confirm(`${LABELS[v.pane.kind]} is still working. Stop it?`)) return;
  destroyView(v);
  v.ws.tree = Lib.remove(v.ws.tree, id) || newPane();
  v.ws.focus = Lib.leaves(v.ws.tree)[0].id;
  showWorkspace(v.ws);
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
  for (const other of views.values()) other.el.classList.toggle('focused', other === v);
  // A control of this pane that was just clicked, such as its model list, keeps the focus.
  if (!v.el.contains(document.activeElement)) (v.term || v.el.querySelector('.chooser button, .browser input'))?.focus();
  markRead(v);
  save();
}

// ---- status ----

function setStatus(v, { state, message, alert }) {
  v.state = state;
  if (message !== undefined) v.message = message.split('\n')[0].slice(0, 200);
  const seen = document.hasFocus() && v === focusedView();
  if (alert && !seen) {
    v.unread = true;
    cmux.notify(v.pane.id, `${LABELS[v.pane.kind]} in ${v.ws.name}`, v.message || STATES[state]);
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
  if (v.thumb) caption(v);
  renderSidebar();
}

function markRead(v) {
  if (!v.unread) return;
  v.unread = false;
  renderStatus(v);
}

function nextUnread() {
  const order = ['needs', 'done'];
  const v = [...views.values()].filter((x) => x.unread).sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state))[0];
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
  const fillButton = button('fill', '', () => toggleSolo(ws)); // layout() names it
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
  clearInterval(v.poll);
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
  const start = async (choice) => {
    if (v.pane.kind !== 'choose') return; // A second key press while the first choice is starting.
    const [kind, resume] = choice.split(':');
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
    el('div', { className: 'agents' }, ...AGENTS.map((a) => el('div', { className: 'agent' },
      choice(a, 'start', mark(el('b', { textContent: LABELS[a] }), a), el('small', { textContent: makers[a] })),
      choice(`${a}:resume`, 'again', 'Pick up an earlier session')))),
    el('div', { className: 'others' }, ...['shell', 'browser', 'model'].map((kind) => choice(kind, '', LABELS[kind]))));
  box.onkeydown = (e) => {
    if (!e.ctrlKey && !e.altKey && kinds[e.key - 1]) start(kinds[e.key - 1]);
  };
  v.body.append(box);
}

function browser(v) {
  const input = el('input', { type: 'text', placeholder: 'Address or search', value: v.pane.url || '' });
  input.setAttribute('aria-label', 'Address');
  const web = document.createElement('webview');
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
  web.addEventListener('did-fail-load', (e) => {
    if (e.isMainFrame && e.errorCode !== -3) v.el.querySelector('.status').textContent = `${e.errorDescription} ${e.validatedURL}`;
  });
  web.addEventListener('did-start-loading', () => (v.el.querySelector('.status').textContent = ''));
  if (v.pane.url) web.src = v.pane.url;
  v.body.append(el('div', { className: 'browser' }, form, web));
}

// Shows a 3D model of the project. With no file picked it follows the newest one, so it shows what an agent just made.
function model(v) {
  const { pane, ws } = v;
  const status = v.el.querySelector('.status');
  const select = el('select', {});
  select.setAttribute('aria-label', '3D model file');
  const frame = el('iframe', { src: 'viewer.html', title: '3D model' });
  let ready = false;
  let shown = { file: '', changed: 0 }; // what the viewer was last given
  const refresh = async () => {
    const files = await cmux.models(ws.cwd);
    if (document.activeElement !== select) {
      const pinned = pane.file && !files.some((f) => f.file === pane.file) ? [{ file: pane.file, name: pane.file }] : [];
      select.replaceChildren(
        el('option', { value: '', textContent: files[0] ? `Newest: ${files[0].name}` : 'Newest model', selected: !pane.file }),
        ...[...pinned, ...files].map((f) => el('option', { value: f.file, textContent: f.name, selected: f.file === pane.file })));
    }
    const file = pane.file || files[0]?.file;
    if (!file) return (status.textContent = 'No 3D model files in this project yet');
    const changed = pane.file ? await cmux.modelChanged(file) : files[0].changed;
    if (!ready || (file === shown.file && changed === shown.changed)) return;
    try {
      const keepView = file === shown.file;
      const { data, changed: at } = await cmux.readModel(file);
      shown = { file, changed: at };
      frame.contentWindow.postMessage({ name: file, data: data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength), keepView }, '*');
    } catch (err) {
      status.textContent = err.message;
    }
  };
  select.onchange = () => {
    if (select.value) pane.file = select.value;
    else delete pane.file;
    save();
    select.blur();
    refresh();
  };
  v.onMessage = (e) => {
    if (e.source !== frame.contentWindow) return;
    if (e.data.ready) {
      ready = true;
      refresh();
    } else if (e.data.model === shown.file) {
      const { error, triangles, size } = e.data;
      status.textContent = error || `${triangles.toLocaleString()} triangles, ${size.join(' \u00D7 ')}`;
    }
  };
  addEventListener('message', v.onMessage);
  // shortcut: asks every 3 seconds instead of watching the folder, switch to fs.watch if this shows in CPU use.
  v.poll = setInterval(() => v.el.classList.contains('hidden') || refresh(), 3000);
  v.body.append(el('div', { className: 'model' }, select, frame));
  refresh();
}

// Opens a model file beside the pane whose output named it.
// A wide pane gets the 3D model beside it. A narrow or high one gets it below, so the terminal keeps its width.
const modelSide = (v) => (v.el.clientWidth > v.el.clientHeight * 1.3 ? 'row' : 'col');
// The 3D button: the project's model opens next to this terminal, and a second click closes it.
function toggleModel(v) {
  const open = Lib.leaves(v.ws.tree).find((p) => p.kind === 'model');
  if (open) closePane(open.id);
  else v.ws.tree = Lib.split(v.ws.tree, v.pane.id, modelSide(v), { ...newPane(), kind: 'model' });
  v.ws.focus = v.pane.id;
  showWorkspace(v.ws);
}
function openModel(v, text) {
  const file = /^([a-z]:|[\\/])/i.test(text) ? text : `${v.pane.cwd || v.ws.cwd}\\${text}`;
  const pane = { ...newPane(), kind: 'model', file };
  v.ws.tree = Lib.split(v.ws.tree, v.pane.id, modelSide(v), pane);
  v.ws.focus = pane.id;
  showWorkspace(v.ws);
}

function terminal(v) {
  const { pane, ws } = v;
  const agent = pane.kind === 'shell' ? null : pane.kind;
  const box = el('div', { className: 'term' });
  v.body.append(box);
  const openLink = (e, url) => e.ctrlKey && cmux.openExternal(url);
  const term = (v.term = new Terminal({
    fontFamily: '"Cascadia Mono", Consolas, monospace',
    fontSize: 13,
    scrollback: 5000,
    windowsPty: { backend: 'conpty', buildNumber: env.build },
    linkHandler: { activate: openLink },
    theme: { background: css('--pane'), foreground: css('--text'), selectionBackground: '#34507a' },
  }));
  v.fit = new FitAddon.FitAddon();
  term.loadAddon(v.fit);
  term.loadAddon(new WebLinksAddon.WebLinksAddon(openLink));
  // A model file name in the output is a link. A click shows the model beside this pane.
  term.registerLinkProvider({
    provideLinks(y, done) {
      const text = term.buffer.active.getLine(y - 1)?.translateToString(true) || '';
      done([...text.matchAll(Lib.MODEL_PATH)].map((m) => ({
        text: m[0],
        range: { start: { x: m.index + 1, y }, end: { x: m.index + m[0].length, y } },
        activate: () => openModel(v, m[0]),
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
    if (data === '\r' && !pane.used) pane.used = true; // A restart with another model then goes on with this conversation.
    if (agent === 'claude') {
      // Claude sends no event when a turn is interrupted.
      if (data === '\x1b' && v.state === 'working') setStatus(v, { state: null });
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
    v.running = false;
    setStatus(v, { state: null, message: '' });
    return true;
  });

  v.observer = new ResizeObserver(() => {
    clearTimeout(v.fitTimer);
    v.fitTimer = setTimeout(() => box.clientWidth > 40 && box.clientHeight > 20 && fit(), 80);
  });
  v.observer.observe(box);

  v.running = true;
  v.started = Date.now(); // A Codex or Antigravity session written to from now on is this pane's.
  renderSidebar(); // It is one more line under its project.
  const speak = el('button', { title: 'Say or type a prompt in a box (Ctrl+Shift+M)', onclick: () => compose(v) }, icon('mic'), 'Speak');
  speak.setAttribute('aria-label', speak.title);
  v.el.querySelector('.status').after(speak);
  speak.after(el('button', { className: 'cad', textContent: '3D', onclick: () => toggleModel(v) })); // layout() names it
  if (agent && fullAccess) v.el.querySelector('.title').append(' (full access)');
  if (agent) modelPicker(v);
  const folder = pane.cwd || ws.cwd;
  const where = el('button', { className: 'where', title: `${folder}\nChoose another project for this terminal`, onclick: () => addWorkspace(v) }, icon('folder'), el('span', { textContent: folderName(folder) }));
  where.setAttribute('aria-label', `Project of this terminal: ${folderName(folder)}. Choose another`);
  v.el.querySelector('.title').after(where);
  cmux
    .spawn({ id: pane.id, agent, sessionId: pane.sessionId, resume: pane.resume, cont: v.cont, model: pane.model, fullAccess, cwd: pane.cwd || ws.cwd, cols: term.cols, rows: term.rows })
    .catch((err) => term.write(`Could not start: ${err.message}\r\n`));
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
      el('option', { value: '', textContent: usual ? `Default: ${usual.name}` : 'Default model' }),
      // Each agent lists its newest model first, so that one is marked.
      ...known.map((m) => el('option', { value: m.id, textContent: m === models[0] ? `${m.name} (newest)` : m.name, selected: m.id === pane.model })));
  };
  options([]);
  cmux.agentModels(pane.kind).then(options, () => {});
  pick.onchange = () => {
    if (isAgent(v) && v.state === 'working' && !confirm(`${LABELS[pane.kind]} is still working. Restart it with the other model?`)) {
      pick.value = pane.model || '';
      return;
    }
    if (pick.value) pane.model = pick.value;
    else delete pane.model;
    restart(v, !!pane.used); // shortcut: Codex and Antigravity go on with the folder's newest conversation, which is another pane's if two share a folder.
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

function appShortcut(e) {
  // e.key follows the keyboard layout, and lower case makes Caps Lock irrelevant.
  const key = e.key.toLowerCase();
  if (e.ctrlKey && e.shiftKey && !e.altKey) {
    if (key === 'n') return () => addWorkspace();
    if (key === 'u') return nextUnread;
    if (key === 'a') return toggleOverview;
    if (key === 'b') return toggleSidebar;
    if (key === 'p') return toggleTree;
    if (key === 'f') return () => toggleSolo();
    if (!active) return;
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
  const key = e.key.toLowerCase();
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
  v.running = false;
  setStatus(v, { state: null, message: '' });
  v.term.write('\r\n[Process ended. Close this pane or split a new one.]\r\n');
});
cmux.onHook((id, ev) => {
  const v = views.get(id);
  if (!v) return;
  if (ev.hook_event_name === 'UserPromptSubmit' && v.pane.sessionId !== ev.session_id) {
    // Saved only now, because a session without a prompt cannot be resumed.
    v.pane.sessionId = ev.session_id;
    save();
  }
  const status = Lib.claudeStatus(ev, v.state);
  if (status) setStatus(v, status);
});
cmux.onFocusPane((id) => views.has(id) && focusPane(id));

window.addEventListener('focus', () => {
  const v = focusedView();
  if (v) markRead(v);
  syncProjects(true);
});
window.addEventListener('beforeunload', saveNow);
document.getElementById('new-workspace').onclick = () => addWorkspace(); // Without the click event, which addWorkspace would take for a terminal.
document.getElementById('new-project-button').onclick = newProject;
document.getElementById('next-unread').onclick = nextUnread;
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
  fullAccess = env.state?.fullAccess === true;
  solo = env.state?.solo === true;
  renderFullAccess();
  workspaces = (env.state?.workspaces || []).map((w) => ({ ...w, branch: '' }));
  showWorkspace(workspaces[env.state?.active] || workspaces[0] || null);
  syncProjects();
  refreshUsage();
  if (!workspaces.length) addWorkspace(); // Nothing is open yet, so the projects are shown straight away.
})();
