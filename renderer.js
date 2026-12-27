const AGENTS = ['claude', 'codex', 'gemini'];
const LABELS = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini', shell: 'Terminal', browser: 'Browser', model: '3D model' };
const STATES = { working: 'Working', needs: 'Needs you', done: 'Finished' };
const stage = document.getElementById('stage');
const views = new Map(); // pane id -> {pane, ws, el, term, fit, state, message, unread, ...}

let workspaces = [];
let active = null;
let fullAccess = false;
let env;

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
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
    workspaces: workspaces.map(({ name, cwd, tree, focus }) => ({ name, cwd, tree, focus })),
  });
}

// ---- workspaces ----

const folderName = (cwd) => cwd.split(/[\\/]/).filter(Boolean).pop();

function openWorkspace(cwd) {
  if (!cwd) return;
  const pane = newPane();
  const ws = { name: folderName(cwd), cwd, tree: pane, focus: pane.id, branch: '' };
  workspaces.push(ws);
  showWorkspace(ws);
}

// The project dropdown: the folders the agents have worked in. The folder dialog is the last choice.
async function addWorkspace() {
  const box = document.getElementById('projects');
  if (box.open) return box.close();
  const folders = await cmux.projects();
  if (!folders.length) return openWorkspace(await cmux.pickFolder());
  const same = (a, b) => a.toLowerCase() === b.toLowerCase();
  const choice = (label, detail, cwd) => {
    const open = async () => {
      box.close();
      const folder = await cwd();
      // A project that is already open is shown, so one project is one workspace.
      const ws = folder && workspaces.find((w) => same(w.cwd, folder));
      if (ws) showWorkspace(ws);
      else openWorkspace(folder);
    };
    return el('button', { onclick: open, title: detail }, label, el('small', { textContent: detail }));
  };
  const filter = el('input', { type: 'search', placeholder: 'Search projects' });
  filter.setAttribute('aria-label', 'Search projects');
  filter.oninput = () => {
    const q = filter.value.trim().toLowerCase();
    for (const b of box.querySelectorAll('button')) b.hidden = !b.textContent.toLowerCase().includes(q);
  };
  filter.onkeydown = (e) => e.key === 'Enter' && box.querySelector('button:not([hidden])')?.click();
  box.replaceChildren(
    filter,
    ...folders.map((cwd) => choice(folderName(cwd) + (workspaces.some((w) => same(w.cwd, cwd)) ? ' (open)' : ''), cwd, () => cwd)),
    choice('Other folder', 'Any folder on this computer', cmux.pickFolder)
  );
  if (!box.open) box.showModal();
}

function showWorkspace(ws) {
  active = ws;
  const fresh = (ws ? Lib.leaves(ws.tree) : []).filter((pane) => !views.has(pane.id)).map((pane) => createView(ws, pane));
  layout();
  fresh.forEach(fill); // After layout, so a terminal starts at its real size and is not resized mid-output.
  if (ws) focusPane(ws.focus);
  refreshWorkspaces();
}

function closeWorkspace(ws) {
  const open = Lib.leaves(ws.tree).map((p) => views.get(p.id)).filter(Boolean);
  if (open.some((v) => isAgent(v) && v.state === 'working') && !confirm(`An agent is still working in ${ws.name}. Stop it?`)) return;
  open.forEach(destroyView);
  const i = workspaces.indexOf(ws);
  workspaces.splice(i, 1);
  if (active === ws) showWorkspace(workspaces[Math.min(i, workspaces.length - 1)] || null);
  else renderSidebar();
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
      if (top) {
        const status = el('span', { className: 'status', textContent: `${LABELS[top.pane.kind]}: ${STATES[top.state]}` });
        status.dataset.state = top.state;
        button.append(status);
        if (top.message) button.append(el('span', { className: 'meta', textContent: top.message }));
      }
      button.classList.toggle('unread', agents.some((v) => v.unread));
      button.setAttribute('aria-current', ws === active);
      const close = el('button', { className: 'ws-close', textContent: '×', onclick: () => closeWorkspace(ws) });
      close.setAttribute('aria-label', `Close workspace ${ws.name}`);
      const item = el('li', {}, button, close);
      if (ws.pr) {
        const { number, state, url } = ws.pr;
        item.append(el('a', { className: 'pr', href: url, textContent: `Pull request #${number}, ${state}`, onclick: (e) => {
          e.preventDefault();
          cmux.openExternal(url);
        } }));
      }
      return item;
    })
  );
  if (hadFocus) list.querySelector('[aria-current="true"]')?.focus();
  document.getElementById('next-unread').disabled = ![...views.values()].some((v) => v.unread);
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

function layout() {
  document.getElementById('new-workspace').textContent = `${active ? active.name : 'Choose a project'} \u25BE`;
  stage.querySelectorAll('.bar, .empty').forEach((n) => n.remove());
  const visible = new Set();
  if (active) {
    const { panes, bars } = Lib.rects(active.tree);
    for (const r of panes) {
      visible.add(r.id);
      Object.assign(views.get(r.id).el.style, {
        left: r.x * 100 + '%', top: r.y * 100 + '%', width: r.w * 100 + '%', height: r.h * 100 + '%',
      });
    }
    for (const b of bars) stage.append(createBar(b));
  } else {
    stage.append(el('div', { className: 'empty', textContent: 'Choose a project at the top left.' }));
  }
  for (const [id, v] of views) v.el.classList.toggle('hidden', !visible.has(id));
  save();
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
  if (v.ws !== active) return showWorkspace(v.ws);
  for (const other of views.values()) other.el.classList.toggle('focused', other === v);
  (v.term || v.el.querySelector('.chooser button, .browser input'))?.focus();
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
  const button = (text, title, fn) => {
    const b = el('button', { textContent: text, title, onclick: fn });
    b.setAttribute('aria-label', title);
    return b;
  };
  const body = el('div', { className: 'body' });
  const root = el('section', { className: 'pane' },
    el('header', {},
      el('span', { className: 'title', textContent: LABELS[pane.kind] || 'New pane' }),
      el('span', { className: 'status' }),
      button('Right', 'Split right (Ctrl+Shift+D)', () => splitPane(pane.id, 'row')),
      button('Down', 'Split down (Ctrl+Shift+E)', () => splitPane(pane.id, 'col')),
      button('×', 'Close pane (Ctrl+Shift+W)', () => closePane(pane.id))),
    body);
  const v = { pane, ws, el: root, body };
  views.set(pane.id, v);
  root.addEventListener('focusin', () => {
    if (active?.focus !== pane.id) focusPane(pane.id);
    else markRead(v);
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
}

function chooser(v) {
  // An "earlier session" choice starts the agent on its own list of past sessions, from any terminal.
  const { model, ...first } = LABELS; // The 3D model choice is last, so the older number keys stay as they were.
  const labels = { ...first, ...Object.fromEntries(AGENTS.map((a) => [`${a}:resume`, `${LABELS[a]}: earlier session`])), model };
  const kinds = Object.keys(labels);
  const start = (choice) => {
    const [kind, resume] = choice.split(':');
    if (resume) v.pane.resume = true;
    v.pane.kind = kind;
    destroyView(v);
    const next = createView(v.ws, v.pane);
    layout();
    fill(next);
    focusPane(v.pane.id);
  };
  const box = el('div', { className: 'chooser' },
    ...kinds.map((k, i) => el('button', { onclick: () => start(k) }, labels[k], el('kbd', { textContent: i + 1 }))));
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

// Shows a 3D model file of the project, and shows it again when an agent changes the file.
function model(v) {
  const { pane, ws } = v;
  const status = v.el.querySelector('.status');
  const select = el('select', {});
  select.setAttribute('aria-label', '3D model file');
  const frame = el('iframe', { src: 'viewer.html', title: '3D model' });
  let ready = false;
  let changed = 0;
  const load = async (keepView) => {
    if (!ready || !pane.file) return;
    try {
      const { data, changed: at } = await cmux.readModel(pane.file);
      changed = at;
      frame.contentWindow.postMessage({ name: pane.file, data: data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength), keepView }, '*');
    } catch (err) {
      status.textContent = err.message;
    }
  };
  const list = async () => {
    const files = await cmux.models(ws.cwd);
    if (!pane.file && files[0]) pane.file = files[0].file;
    const shown = files.some((f) => f.file === pane.file) || !pane.file ? files : [{ file: pane.file, name: pane.file }, ...files];
    select.replaceChildren(...shown.map((f) => el('option', { value: f.file, textContent: f.name, selected: f.file === pane.file })));
    if (!shown.length) status.textContent = 'No 3D model files in this project yet';
  };
  select.onchange = () => {
    pane.file = select.value;
    save();
    load();
  };
  v.onMessage = (e) => {
    if (e.source !== frame.contentWindow) return;
    if (e.data.ready) {
      ready = true;
      load();
    } else if (e.data.model === pane.file) {
      const { error, triangles, size } = e.data;
      status.textContent = error || `${triangles.toLocaleString()} triangles, ${size.join(' \u00D7 ')}`;
    }
  };
  addEventListener('message', v.onMessage);
  // shortcut: asks every 2 seconds instead of watching the folder, switch to fs.watch if this shows in CPU use.
  v.poll = setInterval(async () => {
    if (v.el.classList.contains('hidden')) return;
    if (!pane.file) return list().then(() => load());
    const at = await cmux.modelChanged(pane.file);
    if (at && at !== changed) load(true);
  }, 2000);
  select.onfocus = list;
  v.body.append(el('div', { className: 'model' }, select, frame));
  list().then(() => load());
}

// Opens a model file beside the pane whose output named it.
function openModel(v, text) {
  const file = /^([a-z]:|[\\/])/i.test(text) ? text : `${v.ws.cwd}\\${text}`;
  const pane = { ...newPane(), kind: 'model', file };
  v.ws.tree = Lib.split(v.ws.tree, v.pane.id, 'row', pane);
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
    theme: { background: '#16181d', foreground: '#e3e6ec', selectionBackground: '#3d5a80' },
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
  v.fit.fit();

  term.onData((data) => {
    cmux.write(pane.id, data);
    if (!isAgent(v)) return;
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
    v.fitTimer = setTimeout(() => box.clientWidth > 40 && box.clientHeight > 20 && v.fit.fit(), 80);
  });
  v.observer.observe(box);

  v.running = true;
  if (agent && fullAccess) v.el.querySelector('.title').append(' (full access)');
  cmux
    .spawn({ id: pane.id, agent, sessionId: pane.sessionId, resume: pane.resume, fullAccess, cwd: ws.cwd, cols: term.cols, rows: term.rows })
    .catch((err) => term.write(`Could not start: ${err.message}\r\n`));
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
    if (key === 'n') return addWorkspace;
    if (key === 'u') return nextUnread;
    if (!active) return;
    if (key === 'd') return () => splitPane(active.focus, 'row');
    if (key === 'e') return () => splitPane(active.focus, 'col');
    if (key === 'w') return () => closePane(active.focus);
  } else if (e.ctrlKey && e.altKey && active && e.key.startsWith('Arrow')) {
    const id = Lib.neighbour(active.tree, active.focus, e.key);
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
});
window.addEventListener('beforeunload', saveNow);
document.getElementById('new-workspace').onclick = addWorkspace;
document.getElementById('next-unread').onclick = nextUnread;
document.getElementById('full-access').onclick = toggleFullAccess;
setInterval(refreshWorkspaces, 15000);

(async () => {
  env = await cmux.init();
  fullAccess = env.state?.fullAccess === true;
  renderFullAccess();
  workspaces = (env.state?.workspaces || []).map((w) => ({ ...w, branch: '' }));
  showWorkspace(workspaces[env.state?.active] || workspaces[0] || null);
  if (!workspaces.length) addWorkspace(); // Nothing is open yet, so the projects are shown straight away.
})();
