// The sessions of Claude, Codex and Antigravity on this computer, with the steps each agent wrote down for itself.
// It reads the agents' own records and never writes to them.
const fs = require('fs');
const path = require('path');
const { fileURLToPath } = require('url');
const { inside, isFolder, list } = require('./skills');
const { answers, claudeFolder, codexState, projectOf, rows } = require('./projects');

// The first reading of a record takes its last 2 MB, because one record can hold 150 MB. What an agent adds later is read in full.
// shortcut: a step list written before that last part is missed until the agent writes it again. Read from the start if lists go missing.
const TAIL = 1 << 21;
const STEP = { completed: 'done', done: 'done', in_progress: 'doing' }; // any other word is a step that has not started
const steps = (all, text) => all.map((step) => ({ text: String(step[text]).slice(0, 200), state: STEP[step.status] || 'todo' }));
const firstLine = (text) => String(text || '').trim().split('\n')[0].slice(0, 120);

// The plan of the Claude desktop app: a whole list, or a move along the list it gave before.
function claudePlan(s, { items, advance, done = [], start }) {
  if (items) return void (s.steps = steps(items, 'content'));
  if (!s.steps.length) return void (s.short = true); // the list is further back than this reading began
  const mark = (step, state) => step && (step.state = state);
  if (advance) {
    mark(s.steps.find((step) => step.state === 'doing'), 'done');
    mark(s.steps.find((step) => step.state === 'todo'), 'doing');
  }
  for (const n of done) mark(s.steps[n - 1], 'done'); // counted from 1
  mark(s.steps[start - 1], 'doing');
}

// What one line of an agent's record says about its session: its steps, and whether its turn runs, has ended or waits for an answer.
// Claude Code in a terminal writes no step list. Its TodoWrite and task tools appear in none of the records these readers were made from.
const LINES = {
  claude(s, line) {
    if (!/"type":"(assistant|user|system|custom-title|ai-title|last-prompt)"/.test(line)) return;
    const o = JSON.parse(line);
    if (o.type === 'custom-title') s.custom = o.customTitle;
    else if (o.type === 'ai-title') s.ai = o.aiTitle;
    else if (o.type === 'last-prompt') s.prompt = o.lastPrompt;
    else if (o.type === 'system') {
      if (o.subtype === 'stop_hook_summary' || o.subtype === 'turn_duration') s.state = 'done';
    } else if (o.type === 'assistant') {
      s.state = /^(end_turn|stop_sequence)$/.test(o.message.stop_reason) ? 'done' : 'working';
      for (const part of o.message.content) if (part.name === 'mcp__ccd_turn__update_plan') claudePlan(s, part.input);
    } else if (o.type === 'user') {
      const content = o.message.content;
      const said = typeof content === 'string' ? content : content.find((part) => part.type === 'text')?.text; // nothing for the result of a tool
      if (said === undefined) s.state = 'working';
      else if (said.startsWith('[Request interrupted')) s.state = 'done';
      // A note from Claude Code itself, such as the output of a slash command, starts with a tag and starts no turn.
      else if (!o.isMeta && !said.startsWith('<')) s.state = 'working';
    }
    s.title = firstLine(s.custom || s.ai || s.prompt);
  },
  codex(s, line) {
    if (!line.includes('"event_msg"') && !line.includes('update_plan') && !line.includes('request_user_input') && !(s.asked && line.includes(s.asked))) return;
    const { type, payload: p = {} } = JSON.parse(line);
    if (type === 'event_msg' && p.type === 'task_started') s.state = 'working';
    else if (type === 'event_msg' && (p.type === 'task_complete' || p.type === 'turn_aborted')) s.state = 'done';
    else if (p.type === 'function_call' && p.name === 'update_plan') s.steps = steps(JSON.parse(p.arguments).plan, 'step');
    else if (p.type === 'function_call' && p.name === 'request_user_input') [s.state, s.asked] = ['needs', p.call_id];
    else if (p.type === 'function_call_output' && p.call_id === s.asked) s.state = 'working';
  },
  gemini(s, line) {
    const { type, tool_calls: calls = [] } = JSON.parse(line);
    for (const call of calls) if (call.name === 'update_steps') s.steps = steps(JSON.parse(call.args.steps), 'title');
    if (type === 'USER_INPUT') s.state = 'working';
    else if (type === 'PLANNER_RESPONSE') s.state = calls.some((call) => /^ask_/.test(call.name)) ? 'needs' : calls.length ? 'working' : 'done';
    else if (type !== 'SYSTEM_MESSAGE' && s.state === 'needs') s.state = 'working'; // the line of the answer
  },
};

// Gives the lines that a session's record gained since the last reading to its agent's reader.
async function read(s) {
  const stat = await fs.promises.stat(s.file).catch(() => null);
  if (!stat) return;
  s.time = Math.max(s.time || 0, stat.mtimeMs);
  if (stat.size < s.at) delete s.at; // written anew, so its end is read again
  const first = s.at === undefined;
  const from = first ? Math.max(0, stat.size - TAIL) : s.at;
  let rest = '';
  if (from < stat.size) {
    for await (const chunk of fs.createReadStream(s.file, { start: from, end: stat.size - 1, encoding: 'utf8', highWaterMark: 1 << 20 })) {
      const lines = (rest + chunk).split('\n');
      rest = lines.pop();
      for (const line of lines) {
        try {
          LINES[s.agent](s, line);
        } catch {
          // One line in a shape this app does not know must not hide the rest of the session.
          // The first line of a reading that starts inside the record is such a line: the end of one.
        }
      }
    }
  }
  s.at = stat.size - Buffer.byteLength(rest); // a line still being written is read again when it is whole
  if (s.short && !s.whole) {
    // A move along a plan whose list was not read. The record is read once from its start.
    Object.assign(s, { whole: true, short: false, at: 0, steps: [] });
    await read(s);
  }
}

const each = (source) => {
  try {
    return source();
  } catch {
    return []; // One agent's unreadable record must not hide the other agents' sessions.
  }
};

// The sessions each agent's records name: {agent, id, cwd, file, and what the record's list already says of title, times and state}.
const LIST = {
  claude: ({ home }) =>
    list(path.join(home, '.claude', 'projects')).flatMap((dir) => {
      const files = list(dir).filter((file) => file.endsWith('.jsonl'));
      const cwd = files.length && (folders.get(dir) || folders.set(dir, claudeFolder(dir, files)).get(dir));
      return cwd ? files.map((file) => ({ agent: 'claude', id: path.basename(file, '.jsonl'), cwd, file })) : [];
    }),
  // A thread that Codex started for itself, such as a subagent or a review, names its parent in "source".
  codex: ({ home }) =>
    rows(codexState(path.join(home, '.codex')), "SELECT id, rollout_path AS file, cwd, title, created_at * 1000 AS started, updated_at * 1000 AS time FROM threads WHERE source NOT LIKE '{%'")
      // Codex packs a record away about a week after its session ended, and only the packed file is left.
      .map((thread) => ({ agent: 'codex', ...thread, cwd: (thread.cwd || '').replace(/^\\\\\?\\/, ''), state: fs.existsSync(thread.file) ? '' : 'done' })),
  // The command line keeps a copy of the app's list, and "app_data_dir" names the folder that holds a conversation's transcript.
  gemini: ({ home }) =>
    ['antigravity', 'antigravity-cli'].flatMap((app) => each(() =>
      rows(path.join(home, '.gemini', app, 'conversation_summaries.db'), 'SELECT * FROM conversation_summaries WHERE nesting_depth = 0').flatMap((c) => each(() => {
        const address = JSON.parse(c.workspace_uris || '[]').find((uri) => uri.startsWith('file:'));
        return !address ? [] : [{
          agent: 'gemini', id: c.conversation_id, cwd: fileURLToPath(address), title: c.title || c.preview, time: Date.parse(c.last_modified_time) || 0,
          // An older conversation has no transcript, so the list's own word for it is all there is.
          state: c.has_waiting_steps ? 'needs' : /IDLE$/.test(c.status) ? 'done' : '',
          file: path.join(home, '.gemini', c.app_data_dir || app, 'brain', c.conversation_id, '.system_generated', 'logs', 'transcript.jsonl'),
        }];
      })))),
};
// Where each agent writes while it works, under the home folder.
const ROOTS = { claude: ['.claude/projects'], codex: ['.codex/sessions'], gemini: ['.gemini/antigravity', '.gemini/antigravity-cli'] };
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

const sessions = new Map(); // "agent id" -> session
const folders = new Map(); // one of Claude's session folders -> its project folder
const places = new Map(); // a folder as an agent wrote it -> {cwd: its project, folder, copy}, or null for one that is gone or is an agent's own scratch folder
const skipped = new Set(); // "agent id" of the sessions that are left out, so their records are not looked up again each time they are written to
const asked = new Map(); // "agent id" -> how often, and when last, the agent's list was taken again for that session
const watchers = [];
let reading = null; // every reading so far, one after another. The first begins when the tree is first shown.
let changes = new Map(); // agent -> ids of the sessions whose records were written to
let timer = null;
let sent = ''; // the list as the window last got it

function place(cwd, { home, localAppData }) {
  if (!answers(cwd)) return null; // asked again at the next reading
  if (!places.has(cwd)) {
    let real = '';
    try {
      if (isFolder(cwd)) real = fs.realpathSync.native(cwd); // "c:/x" and "C:\X" are one folder
    } catch {
      // A folder that Windows cannot be asked about, such as one on a drive that is not there. Its sessions are left out.
    }
    // A session in a copy of a project is listed under the project, with the copy's folder and name.
    const { cwd: project, copy } = real ? projectOf(real, home) : {};
    places.set(cwd, real && !inside(localAppData, real) && !inside(path.join(home, '.codex'), real) ? { cwd: project, ...(copy && { copy, folder: real }) } : null);
  }
  return places.get(cwd);
}

// Takes an agent's list of sessions again. A session that is already known keeps what was read from its record.
function relist(agent, where) {
  const all = each(() => LIST[agent](where));
  // A session without a record has its state from the list alone, so what the list said last time counts no longer.
  if (all.length) for (const s of sessions.values()) if (s.agent === agent && s.at === undefined) s.state = '';
  for (const found of all) {
    const at = place(found.cwd, where);
    const key = `${agent} ${found.id}`;
    if (!at) {
      skipped.add(key);
      continue;
    }
    const s = sessions.get(key) || { steps: [], state: '' };
    const state = s.at === undefined ? found.state || s.state : s.state; // the record itself knows better than the list
    sessions.set(key, Object.assign(s, found, { ...at, state, title: firstLine(found.title ?? s.title), time: Math.max(found.time || 0, s.time || 0) }));
  }
}

// shortcut: the window gets the whole list each time, which is 15 KB for 50 sessions. Send only the changed sessions if a computer has thousands.
const view = () =>
  [...sessions.values()].map(({ agent, id, cwd, copy, folder, title, started = 0, time, state, steps }) => ({ agent, id, cwd, ...(copy && { copy, folder }), title, started, time, state, steps }));

// Forgets the sessions of a copy that was deleted, and gives the list without them. Its folder is gone, so they cannot go on.
function forget(dir) {
  for (const [cwd, at] of places) if (at?.folder && inside(dir, at.folder)) places.delete(cwd); // a later copy can get the same folder
  for (const [key, s] of sessions) {
    if (!s.folder || !inside(dir, s.folder)) continue;
    sessions.delete(key);
    skipped.add(key);
  }
  return reading && view(); // nothing before the first reading
}

// Starts reading on the first call and gives every session. `changed` gets the whole list again when an agent has written to a record.
function watch(where, changed) {
  // One round after another, because two readings of one record at once would count a move along a plan twice.
  const round = async () => {
    const written = changes;
    changes = new Map();
    // An agent's list is taken again for a session it does not name yet. Codex names a session's title a moment after its record begins,
    // so a session without one counts too. Ten times at once and then every half minute, because a record of an agent's own helper is never named.
    const unlisted = (agent, id) => {
      const key = `${agent} ${id}`;
      const s = sessions.get(key);
      if (s ? agent === 'claude' || s.title : skipped.has(key)) return false;
      const { tries = 0, last = 0 } = asked.get(key) || {};
      if (tries >= 10 && Date.now() - last < 30000) return false;
      asked.set(key, { tries: tries + 1, last: Date.now() });
      return true;
    };
    for (const [agent, ids] of written) {
      // '' stands for Antigravity's list itself, which was written to.
      if (ids.has('') || [...ids].some((id) => unlisted(agent, id))) relist(agent, where);
      for (const id of ids) {
        const key = `${agent} ${id}`;
        const s = sessions.get(key);
        if (!s) continue;
        // Claude's record is the session, so a session whose record was deleted is gone.
        // shortcut: a session of Codex or Antigravity that is deleted, and one whose project folder is deleted, stay listed until the app is started again.
        if (agent === 'claude' && !fs.existsSync(s.file)) sessions.delete(key);
        else await read(s).catch(() => {});
      }
    }
    // A write to a record that the tree leaves out changes nothing.
    const list = view();
    const text = JSON.stringify(list);
    if (text === sent) return;
    sent = text;
    changed(list);
  };
  reading ??= (async () => {
    for (const [agent, roots] of Object.entries(ROOTS)) {
      for (const root of roots) {
        try {
          const watcher = fs.watch(path.join(where.home, root), { recursive: true }, (_event, name) => {
            const file = String(name);
            // A subagent of Claude writes to "<session id>\\subagents", and while it works its session works.
            const parent = file.match(/([0-9a-f-]{36})[\\/]subagents[\\/]/i)?.[1];
            if (sessions.has(`claude ${parent}`)) sessions.get(`claude ${parent}`).time = Date.now();
            // The last id in a path is the session's: "<folder>\\<id>.jsonl", "rollout-<time>-<id>.jsonl", "brain\\<id>\\...\\transcript.jsonl".
            const id = file.endsWith('.jsonl') && (parent || file.match(UUID)?.pop());
            // Antigravity's list is the only word on a conversation that has no transcript. Other files name no session.
            if (!id && !(agent === 'gemini' && file.includes('conversation_summaries.db'))) return;
            changes.set(agent, (changes.get(agent) || new Set()).add(id || ''));
            // At most two rounds a second, however fast an agent writes.
            timer ??= setTimeout(() => {
              timer = null;
              reading = reading.then(round).catch((err) => console.error('Sessions not read:', err.message));
            }, 500);
          });
          watcher.on('error', () => watcher.close()); // The folder is gone. Its sessions stay as they were last read.
          watchers.push(watcher);
        } catch {
          // This agent is not installed, so it has no records to watch.
        }
      }
    }
    for (const agent of Object.keys(LIST)) relist(agent, where);
    const todo = [...sessions.values()];
    await Promise.all(Array.from({ length: 8 }, async () => {
      for (let s; (s = todo.pop()); ) await read(s).catch(() => {});
    }));
  })();
  return reading.then(view);
}

// For the tests: lets go of the folders and forgets every session.
function stop() {
  watchers.splice(0).forEach((watcher) => watcher.close());
  clearTimeout(timer);
  for (const map of [sessions, folders, places, changes, skipped, asked]) map.clear();
  reading = timer = null;
  sent = '';
}

module.exports = { watch, stop, forget, LINES };
