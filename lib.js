// Pure functions shared by the window and the tests.
const Lib = {
  // A layout is a leaf {id, kind, ...} or a split {dir: 'row' | 'col', ratio, a, b}.
  leaves(node) {
    return !node ? [] : node.a ? [...Lib.leaves(node.a), ...Lib.leaves(node.b)] : [node];
  },

  split(node, id, dir, leaf) {
    if (node.id === id) return { dir, ratio: 0.5, a: node, b: leaf };
    if (!node.a) return node;
    return { ...node, a: Lib.split(node.a, id, dir, leaf), b: Lib.split(node.b, id, dir, leaf) };
  },

  remove(node, id) {
    if (node.id === id) return null;
    if (!node.a) return node;
    const a = Lib.remove(node.a, id);
    const b = Lib.remove(node.b, id);
    return a && b ? { ...node, a, b } : a || b;
  },

  // Rectangles as fractions of the workspace area. Panes are positioned with these
  // and never moved in the DOM, because moving a webview reloads its page.
  rects(node, r = { x: 0, y: 0, w: 1, h: 1 }, out = { panes: [], bars: [] }) {
    if (!node.a) {
      out.panes.push({ id: node.id, ...r });
      return out;
    }
    const row = node.dir === 'row';
    const first = row ? { ...r, w: r.w * node.ratio } : { ...r, h: r.h * node.ratio };
    const second = row
      ? { ...r, x: r.x + first.w, w: r.w - first.w }
      : { ...r, y: r.y + first.h, h: r.h - first.h };
    out.bars.push({ node, dir: node.dir, x: second.x, y: second.y, area: r });
    Lib.rects(node.a, first, out);
    Lib.rects(node.b, second, out);
    return out;
  },

  // Where a new pane fits best in a layout that is `width` by `height`: {id, dir}, the largest pane and the side along which to halve it.
  roomiest(tree, width, height) {
    const [r] = Lib.rects(tree).panes.sort((a, b) => b.w * b.h - a.w * a.h);
    return { id: r.id, dir: r.w * width > r.h * height * 1.3 ? 'row' : 'col' };
  },

  // The tasks that run or wait for an answer, for the top of the task list: the waiting ones first, then the newest.
  tasks: (sessions) =>
    sessions.filter((s) => s.state === 'needs' || s.state === 'working').sort((a, b) => (b.state === 'needs') - (a.state === 'needs') || (b.started || 0) - (a.started || 0)),

  // A project's sessions by branch: [{dir, name, copy, sessions}], the project folder first (without dir), then each copy.
  // copies are the copies that exist now, which are listed without a session too.
  branches(sessions, copies = []) {
    const trunk = { dir: '', name: '', sessions: [] };
    const found = new Map(copies.map((copy) => [copy.dir.toLowerCase(), { dir: copy.dir, name: copy.name, copy, sessions: [] }]));
    for (const s of sessions) {
      if (!s.copy) {
        trunk.sessions.push(s);
        continue;
      }
      const dir = Lib.copyOf(copies, s.folder)?.dir || s.folder;
      if (!found.has(dir.toLowerCase())) found.set(dir.toLowerCase(), { dir, name: s.copy, sessions: [] });
      found.get(dir.toLowerCase()).sessions.push(s);
    }
    return [trunk, ...found.values()];
  },

  // The copy of a project that a folder is in, or undefined. copies is what copies.js gives.
  copyOf(copies, folder) {
    const at = `${folder}\\`.toLowerCase();
    return copies?.find((c) => at.startsWith(`${c.dir}\\`.toLowerCase()));
  },

  // Which pane a Codex or Antigravity session belongs to that was just written for the first time. The agent does not say, so it is the pane
  // in that folder where Enter was pressed last. Two panes in the same quarter of a minute leave it open, because a wrong guess mixes up
  // two conversations. panes is [{id, kind, cwd, started, sent}], the running agents.
  newSessionPane(session, panes, now = Date.now()) {
    const near = panes.filter((p) => p.kind === session.agent && p.cwd.toLowerCase() === (session.folder || session.cwd).toLowerCase() && p.started - 2000 < session.started && now - p.sent < 15000);
    return near.length === 1 ? near[0].id : undefined;
  },

  // Cuts the sound of a microphone into phrases at the pauses, for the speech recognizer.
  // push() takes the next block of samples and returns the phrases that ended with it. flush() returns the phrase still being said.
  // level is how loud the last block was, from 0 to 1, for a meter.
  phrases(rate, { pause = 0.7, longest = 20, lead = 0.3 } = {}) {
    let room = 0.004; // how loud the room is with nobody speaking, followed slowly
    let open = null; // the blocks of the phrase being said
    let quiet = 0; // seconds of silence at its end
    let length = 0;
    let voiced = 0; // seconds of it that were speech
    let before = []; // the last blocks before any speech, so the first syllable is kept
    const joined = () => {
      const phrase = new Float32Array(open.reduce((n, b) => n + b.length, 0));
      open.reduce((at, b) => (phrase.set(b, at), at + b.length), 0);
      return phrase;
    };
    const close = () => {
      const phrase = voiced >= 0.2 ? joined() : null; // shorter is a click or a cough
      open = null;
      return phrase;
    };
    const cut = {
      level: 0,
      push(block) {
        const loud = Math.sqrt(block.reduce((sum, s) => sum + s * s, 0) / block.length);
        const seconds = block.length / rate;
        const speech = loud > Math.max(0.01, room * 3);
        if (!speech) room += (loud - room) * 0.05;
        cut.level = Math.min(1, loud * 6);
        if (!open) {
          before.push(block);
          if (before.length * seconds > lead) before.shift();
          if (!speech) return [];
          [open, before, quiet, length, voiced] = [before, [], 0, before.length * seconds, seconds];
          return [];
        }
        open.push(block);
        length += seconds;
        if (speech) [quiet, voiced] = [0, voiced + seconds];
        else quiet += seconds;
        if (quiet < pause && length < longest) return [];
        const phrase = close();
        return phrase ? [phrase] : [];
      },
      flush: () => (open ? close() : null),
      // The phrase as far as it has been said, for words that appear before it ends.
      current: () => (open && voiced >= 0.3 ? joined() : null),
    };
    return cut;
  },

  // The words of a phrase as the recognizer wrote them, without its names for sounds that are not speech,
  // such as [BLANK_AUDIO] or (keyboard clicking).
  spokenWords(text) {
    return String(text).replace(/\[[^\]]*\]/g, ' ').replace(/^\s*\([^)]*\)\s*$/, '').replace(/\s+/g, ' ').trim();
  },

  // The letter size of a terminal that is `width` pixels wide. A narrow one gets smaller letters, down to 10,
  // so about 80 fit in a line and the agents' status rows do not wrap. A letter is 0.6 of its size wide.
  fontSize: (width) => Math.max(10, Math.min(13, Math.floor(width / 48))),

  // Equal shares of the window for n projects: side by side up to three, then in rows. A short last row is stretched.
  cells(n) {
    const cols = n <= 3 ? n : Math.ceil(Math.sqrt(n));
    const rows = Math.ceil(n / cols);
    return Array.from({ length: n }, (_, i) => {
      const row = Math.floor(i / cols);
      const inRow = row < rows - 1 ? cols : n - cols * (rows - 1);
      return { x: (i % cols) / inRow, y: row / rows, w: 1 / inRow, h: 1 / rows };
    });
  },

  neighbour(tree, id, key, panes = Lib.rects(tree).panes) {
    const from = panes.find((p) => p.id === id);
    if (!from) return undefined;
    const e = 1e-6;
    const overlapsY = (p) => p.y < from.y + from.h - e && p.y + p.h > from.y + e;
    const overlapsX = (p) => p.x < from.x + from.w - e && p.x + p.w > from.x + e;
    const touches = {
      ArrowLeft: (p) => overlapsY(p) && Math.abs(p.x + p.w - from.x) < e,
      ArrowRight: (p) => overlapsY(p) && Math.abs(from.x + from.w - p.x) < e,
      ArrowUp: (p) => overlapsX(p) && Math.abs(p.y + p.h - from.y) < e,
      ArrowDown: (p) => overlapsX(p) && Math.abs(from.y + from.h - p.y) < e,
    }[key];
    return panes.find(touches)?.id;
  },

  // Maps a Claude Code hook event to {state, message, alert}, or null for no change.
  claudeStatus(ev, current) {
    const needs = (message) => ({ state: 'needs', message, alert: true });
    switch (ev.hook_event_name) {
      case 'UserPromptSubmit':
        return { state: 'working', message: ev.prompt || '' };
      case 'PermissionRequest':
        return needs(`Permission needed: ${ev.tool_name}`);
      case 'PreToolUse':
        if (ev.tool_name === 'AskUserQuestion') return needs('Claude has a question');
        // falls through
      case 'PostToolUse':
        // A subagent's tool call must not clear a prompt that is still on screen.
        return ev.agent_id && current === 'needs' ? null : { state: 'working' };
      case 'Notification':
        return ['permission_prompt', 'elicitation_dialog', 'elicitation_url_dialog', 'agent_needs_input'].includes(
          ev.notification_type
        ) && current !== 'needs'
          ? needs(ev.message)
          : null;
      case 'Stop':
        return { state: 'done', message: ev.last_assistant_message || 'Finished', alert: true };
      case 'StopFailure':
        return { state: 'done', message: 'Stopped by an error', alert: true };
      default:
        return null;
    }
  },

  // Text of an OSC 9 / 99 / 777 desktop notification, or null when it is something else.
  oscMessage(code, data) {
    if (code === 9) return /^\d+;/.test(data) ? null : data; // 9;4 is progress, 9;9 is the folder
    if (code === 777) return data.startsWith('notify;') ? data.split(';').slice(1).join(': ') : null;
    return data.slice(data.indexOf(';') + 1) || null;
  },

  // Codex and Antigravity send one kind of notification for a finished turn and for a question.
  // "3 days ago" for a time in ms. Empty for no time.
  ago(time, now = Date.now()) {
    if (!time) return '';
    const days = Math.floor((now - time) / 86400000);
    if (days < 1) return 'today';
    if (days < 2) return 'yesterday';
    if (days < 60) return `${days} days ago`;
    return days < 730 ? `${Math.floor(days / 30)} months ago` : `${Math.floor(days / 365)} years ago`;
  },

  // Project folders in the chosen order. dates is {folder: {used, pushed}}, opened is {folder: time}.
  // Folders without a date keep the order they came in, after the dated ones.
  sortProjects(folders, by, dates = {}, opened = {}) {
    const name = (cwd) => cwd.split(/[\\/]/).filter(Boolean).pop().toLowerCase();
    // 'recent' is the latest of all three: opened here, used by an agent, pushed.
    const last = (cwd) => Math.max(dates[cwd]?.used || 0, opened[cwd] || 0);
    const time = (cwd) => (by === 'pushed' ? dates[cwd]?.pushed || 0 : by === 'recent' ? Math.max(last(cwd), dates[cwd]?.pushed || 0) : last(cwd));
    if (by === 'name') return [...folders].sort((a, b) => name(a).localeCompare(name(b)));
    // Folders never opened follow in the order of their last push.
    return [...folders].sort((a, b) => time(b) - time(a) || (dates[b]?.pushed || 0) - (dates[a]?.pushed || 0)); // sort is stable
  },

  // The folder that holds the most of the given projects, with a "\\" at its end. A new project goes there.
  usualParent(folders) {
    const parents = folders.map((cwd) => cwd.slice(0, cwd.lastIndexOf('\\') + 1));
    const count = (parent) => parents.filter((p) => p === parent).length;
    return [...parents].sort((a, b) => count(b) - count(a))[0];
  },

  // What this app itself says to an agent. Each is one line of less than 200 letters, as long as a hook reports, and goOn is part of a command line.
  NOTES: {
    goOn: 'cmux was closed and opened again. Go on where you left off.',
    wrapUp: 'cmux restarts in a moment. Finish the step you are on, save your work and end your turn. After the restart you are asked to go on.',
    stay: 'The restart of cmux was cancelled. Go on where you left off.',
  },

  // What a pane keeps about its agent's work, so that the next start knows who was stopped at it: {state, text}, or undefined for no work.
  // message comes with a new prompt. A question of the agent keeps the prompt it is about, and so do this app's own notes.
  task(state, message, before) {
    if (state !== 'working' && state !== 'needs') return undefined;
    return { state, text: (state === 'working' && !Object.values(Lib.NOTES).includes(message) && message) || before?.text || '' };
  },

  noticeState(message) {
    return /^(approval requested|codex wants|questions? requested|plan mode prompt|waiting for)/i.test(message) ? 'needs' : 'done';
  },

  // "5 min ago" for a session's last write. From a day on it is ago().
  since(time, now = Date.now()) {
    const min = Math.floor((now - time) / 60000);
    if (!time || min >= 1440) return Lib.ago(time, now);
    return min < 1 ? 'now' : min < 60 ? `${min} min ago` : `${Math.floor(min / 60)} h ago`;
  },

  // What a browser pane says when a page does not open. code is Chromium's own word for the reason.
  pageError(code, url) {
    if (/CONNECTION_(REFUSED|TIMED_OUT|RESET)|EMPTY_RESPONSE/.test(code)) return `Nothing answers at ${url}. Check that its server is running.`;
    if (/NAME_NOT_RESOLVED/.test(code)) return `There is no site at ${url}. Check the address and the internet connection.`;
    if (/INTERNET_DISCONNECTED|NETWORK_CHANGED/.test(code)) return 'This computer is offline.';
    return `${url} did not open: ${code}`;
  },

  // How long a task has been running.
  lasting(from, now = Date.now()) {
    const min = Math.floor((now - from) / 60000);
    return min < 1 ? 'now' : min < 60 ? `for ${min} min` : `for ${Math.floor(min / 60)} h`;
  },

  // The key of a shortcut, as on an English keyboard: the digit of a digit key, and the letter of a key that writes another alphabet.
  key(e) {
    if (/^Digit\d$/.test(e.code)) return e.code[5];
    return e.key.length === 1 && e.key > '~' && /^Key[A-Z]$/.test(e.code) ? e.code[3].toLowerCase() : e.key.toLowerCase();
  },

  // The state of a session in the progress tree: its pane's while a pane runs it and reports one, else what its record says.
  // shortcut: a record's "working" counts for 5 minutes after its last write, so a longer quiet tool run shows no state. Ask the agent's process when that matters.
  sessionState(session, paneState, now = Date.now()) {
    if (paneState) return paneState;
    return session.state === 'working' && now - session.time > 300000 ? '' : session.state || '';
  },

  // Which pane runs which session, as a Map of session -> pane id. panes is [{id, kind, cwd, sessionId, started, idle}], the running agents.
  // An idle one was given no prompt yet, so it has no session.
  // A pane that knows its session id comes first. Claude names its session through its hooks. Codex and Antigravity do not,
  // so such a pane gets the newest session of its agent and folder that was written to since the pane started.
  // shortcut: two panes of one agent in one folder can swap sessions, and a session from another terminal in that folder can be taken for the pane's. Read the id from the agent once it offers one.
  sessionPanes(sessions, panes) {
    const runs = new Map();
    for (const p of panes) {
      const s = sessions.find((s) => s.agent === p.kind && s.id === p.sessionId);
      if (s) runs.set(s, p.id);
    }
    const known = new Set(runs.values());
    for (const p of panes) {
      if (known.has(p.id) || p.kind === 'claude' || p.idle) continue;
      const s = sessions
        .filter((s) => !runs.has(s) && s.agent === p.kind && (s.folder || s.cwd).toLowerCase() === p.cwd.toLowerCase() && s.time >= p.started)
        .sort((a, b) => b.time - a.time)[0];
      if (s) runs.set(s, p.id);
    }
    return runs;
  },

  // The progress tree: [{cwd, time, state, needs, done, total, sessions}], the project with the newest session first.
  // The sessions carry their state already. folders are the open projects, which are listed without a session too.
  // A filter leaves the sessions in that state and the projects that have one. The sums are those of the sessions left.
  progressTree(sessions, folders, filter) {
    const projects = new Map(folders.map((cwd) => [cwd.toLowerCase(), { cwd, sessions: [] }]));
    for (const s of sessions) {
      if (filter && s.state !== filter) continue;
      const key = s.cwd.toLowerCase(); // "c:\x" and "C:\X" are one project
      if (!projects.has(key)) projects.set(key, { cwd: s.cwd, sessions: [] });
      const steps = s.steps || []; // A record without a list must not take the sidebar down with it.
      projects.get(key).sessions.push({ ...s, steps, done: steps.filter((step) => step.state === 'done').length, total: steps.length });
    }
    return [...projects.values()]
      .filter((p) => !filter || p.sessions.length)
      .map((p) => {
        p.sessions.sort((a, b) => b.time - a.time);
        const sum = (key) => p.sessions.reduce((n, s) => n + s[key], 0);
        return {
          ...p,
          time: p.sessions[0]?.time || 0,
          // The most urgent session speaks for the project.
          state: ['needs', 'working', 'done'].find((state) => p.sessions.some((s) => s.state === state)) || '',
          needs: p.sessions.filter((s) => s.state === 'needs').length,
          done: sum('done'),
          total: sum('total'),
        };
      })
      .sort((a, b) => b.time - a.time); // sort is stable, so open projects without a session keep their order, last
  },

  // Ports that the processes in `roots`, or any process they started, listen on.
  // procs is [[pid, parent pid]], listeners is [[port, pid]].
  // shortcut: a parent pid that Windows gave to a new process adopts the wrong children, compare start times if a wrong port shows.
  ports(roots, procs, listeners) {
    const mine = new Set(roots);
    for (let grew = true; grew; ) {
      grew = false;
      for (const [pid, parent] of procs) {
        if (mine.has(parent) && !mine.has(pid)) grew = mine.add(pid);
      }
    }
    return [...new Set(listeners.filter(([, pid]) => mine.has(pid)).map(([port]) => port))].sort((a, b) => a - b);
  },

  // Columns and cell size at which tiles of the given sizes are largest and all fit an area without scrolling.
  // extra is the height a tile needs besides its picture.
  grid(sizes, width, height, gap, extra) {
    let best = { cols: 1, cellW: width, cellH: height, scale: 0 };
    for (let cols = 1; cols <= sizes.length; cols++) {
      const rows = Math.ceil(sizes.length / cols);
      const cellW = (width - gap * (cols - 1)) / cols;
      const cellH = (height - gap * (rows - 1)) / rows;
      const scale = Math.min(...sizes.map((s) => Math.min(cellW / s.w, (cellH - extra) / s.h)));
      if (scale > best.scale) best = { cols, cellW, cellH, scale };
    }
    return best;
  },

  // Finds the paths in a line of text that end in a type the 3D and artifacts pane can show. A web address is none.
  // Only the project's own folder may have spaces in it.
  workPaths(folder) {
    const own = folder.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const name = '[^\\s"\'`<>|*?()\\[\\]]';
    return new RegExp(`(?<!${name})(?:${own}[\\\\/]|(?!\\w{2,}:)(?:[a-z]:)?)${name}+\\.(?:stl|3mf|step|stp|obj|glb|gltf|html?|svg|png|jpe?g|gif|webp|pdf)\\b`, 'gi');
  },

  // The address of an artifact on claude.ai.
  ARTIFACT: /https:\/\/claude\.ai\/(?:[\w-]+\/)*artifacts?\/[\w-]+/,

  parseUrl(text) {
    const t = text.trim();
    if (/^https?:\/\//i.test(t)) return t;
    if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(t)) return 'http://' + t;
    if (/^[^\s/]+\.[^\s]+$/.test(t)) return 'https://' + t;
    return 'https://www.google.com/search?q=' + encodeURIComponent(t);
  },
};

if (typeof module !== 'undefined') module.exports = Lib;
