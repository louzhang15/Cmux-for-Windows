const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const { watch, stop, LINES } = require('../progress');

// The lines have the shapes found in real records of Claude 2.1.358, Codex and Antigravity in December 2026, with the unused keys left out.
const said = (agent, ...records) => {
  const s = { steps: [], state: '' };
  for (const record of records) LINES[agent](s, JSON.stringify(record));
  return s;
};
const states = (s) => s.steps.map((step) => step.state).join(' ');

const prompt = { type: 'user', permissionMode: 'default', message: { role: 'user', content: 'Build the thing' } };
const plan = (input, stop_reason = 'tool_use') =>
  ({ type: 'assistant', message: { stop_reason, content: [{ type: 'tool_use', id: 't', name: 'mcp__ccd_turn__update_plan', input }] } });
const items = plan({ scope: 'first_task', items: [{ content: 'Read the code', status: 'in_progress' }, { content: 'Write it', status: 'pending' }, { content: 'Test it', status: 'pending' }] });
const ended = { type: 'assistant', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Done.' }] } };

test('a Claude record gives the plan of the desktop app, the turn and a title', () => {
  assert.equal(said('claude', prompt).state, 'working');
  const s = said('claude', prompt, items);
  assert.deepEqual(s.steps, [{ text: 'Read the code', state: 'doing' }, { text: 'Write it', state: 'todo' }, { text: 'Test it', state: 'todo' }]);
  assert.equal(states(said('claude', items, plan({ advance: true }))), 'done doing todo');
  assert.equal(states(said('claude', items, plan({ done: [1, 2], start: 3 }))), 'done done doing');
  assert.equal(said('claude', plan({ advance: true })).short, true); // its list is further back, so the record is read from the start
  assert.equal(said('claude', prompt, items, ended).state, 'done');
  assert.equal(said('claude', prompt, { type: 'system', subtype: 'stop_hook_summary' }).state, 'done');
  const result = { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'ok' }] } };
  assert.equal(said('claude', ended, result).state, 'working');
  assert.equal(said('claude', prompt, { type: 'user', message: { content: [{ type: 'text', text: '[Request interrupted by user]' }] } }).state, 'done');
  // The output of a slash command is written as a user line, and starts no turn.
  assert.equal(said('claude', ended, { type: 'user', message: { content: '<local-command-stdout>Set</local-command-stdout>' } }).state, 'done');
  assert.equal(said('claude', { type: 'last-prompt', lastPrompt: 'fix the bug\nplease' }).title, 'fix the bug');
  assert.equal(said('claude', { type: 'last-prompt', lastPrompt: 'x' }, { type: 'ai-title', aiTitle: 'Fix a bug' }).title, 'Fix a bug');
  assert.equal(said('claude', { type: 'custom-title', customTitle: 'Mine' }, { type: 'ai-title', aiTitle: 'Fix a bug' }).title, 'Mine');
  // A line of another kind that only quotes one of these is left alone.
  assert.equal(said('claude', ended, { type: 'api-request-blob', message: { content: [{ note: '"type":"user"' }] } }).state, 'done');
});

const event = (type) => ({ type: 'event_msg', payload: { type } });
const call = (name, args, call_id = 'c1') => ({ type: 'response_item', payload: { type: 'function_call', name, arguments: JSON.stringify(args), call_id } });

test('a Codex record gives the turn, a question and the plan', () => {
  assert.equal(said('codex', event('task_started')).state, 'working');
  assert.equal(said('codex', event('task_started'), event('token_count'), event('task_complete')).state, 'done');
  assert.equal(said('codex', event('task_started'), event('turn_aborted')).state, 'done');
  const s = said('codex', event('task_started'), call('update_plan', { plan: [{ step: 'A', status: 'completed' }, { step: 'B', status: 'in_progress' }, { step: 'C', status: 'pending' }] }));
  assert.deepEqual(s.steps, [{ text: 'A', state: 'done' }, { text: 'B', state: 'doing' }, { text: 'C', state: 'todo' }]);
  const asked = [event('task_started'), call('request_user_input', { questions: [] }, 'c7')];
  assert.equal(said('codex', ...asked).state, 'needs');
  assert.equal(said('codex', ...asked, { type: 'response_item', payload: { type: 'function_call_output', call_id: 'c7', output: 'yes' } }).state, 'working');
  assert.equal(said('codex', event('task_started'), call('request_user_input_async', {})).state, 'working'); // that one does not wait
});

const turn = (type, ...calls) => ({ type, status: 'DONE', tool_calls: calls.length ? calls : undefined });
const update = { name: 'update_steps', args: { steps: JSON.stringify([{ title: 'Sketch', status: 'done' }, { title: 'Extrude', status: 'in_progress' }, { title: 'Export', status: 'pending' }]) } };

test('an Antigravity transcript gives the turn, a question and the steps', () => {
  assert.equal(said('gemini', turn('USER_INPUT')).state, 'working');
  const s = said('gemini', turn('USER_INPUT'), turn('PLANNER_RESPONSE', update));
  assert.equal(s.state, 'working');
  assert.deepEqual(s.steps, [{ text: 'Sketch', state: 'done' }, { text: 'Extrude', state: 'doing' }, { text: 'Export', state: 'todo' }]);
  const asked = [turn('USER_INPUT'), turn('PLANNER_RESPONSE', { name: 'ask_question', args: {} })];
  assert.equal(said('gemini', ...asked).state, 'needs');
  assert.equal(said('gemini', ...asked, turn('GENERIC')).state, 'working');
  assert.equal(said('gemini', turn('USER_INPUT'), turn('PLANNER_RESPONSE')).state, 'done');
  assert.equal(said('gemini', turn('USER_INPUT'), turn('PLANNER_RESPONSE'), turn('SYSTEM_MESSAGE')).state, 'done');
});

test('the sessions of all three agents are listed from their records, and followed while the agents write', { timeout: 120000 }, async (t) => {
  const { DatabaseSync } = require('node:sqlite');
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cmux-win-progress-')));
  t.after(() => {
    stop();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const folder = (...parts) => {
    const dir = path.join(root, ...parts);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  };
  const where = { home: folder('home'), localAppData: folder('local') };
  const [alpha, beta, scratch] = [folder('work', 'alpha'), folder('work', 'beta'), folder('local', 'scratch')];
  const gone = path.join(root, 'work', 'gone');
  const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const jsonl = (file, ...records) => (fs.writeFileSync(file, records.map((r) => JSON.stringify(r) + '\n').join('')), file);

  // Claude: one folder of records per project folder, and each line names the folder in "cwd".
  const claude = (cwd, n, ...records) =>
    jsonl(path.join(folder('home', '.claude', 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-')), `${id(n)}.jsonl`), { type: 'user', cwd, message: { content: 'Go' } }, ...records);
  const live = claude(alpha, 1, items, { type: 'ai-title', aiTitle: 'Build the thing' });
  claude(scratch, 2, ended);
  claude(gone, 3, ended);
  // Its list is 2 MB back, and the end of the record only moves along it.
  claude(beta, 4, items, { type: 'attachment', attachment: 'x'.repeat((1 << 21) + 100) }, plan({ advance: true }), ended);
  // The end that is read first begins on a line break here, and the title lies across the first two pieces that are read of it.
  const pad = (bytes) => ({ type: 'attachment', a: 'x'.repeat(bytes - 28) });
  assert.equal(JSON.stringify(pad(100)).length, 100);
  const across = { type: 'ai-title', aiTitle: 'Across two pieces', pad: 'x'.repeat(1000) };
  const before = (1 << 20) - 502;
  claude(alpha, 12, pad(5000), pad(before), across, pad((1 << 21) - before - JSON.stringify(across).length - 4));
  // A folder that Windows refuses to look up hides its own session only.
  claude(`${alpha}\u0000x`, 13, ended);

  // Codex: its database lists the threads, and each thread has a record of its turns.
  const codex = folder('home', '.codex');
  const rollout = jsonl(path.join(folder('home', '.codex', 'sessions', '2026', '12', '27'), `rollout-2026-12-27T05-16-26-${id(5)}.jsonl`), event('task_started'));
  const db = new DatabaseSync(path.join(codex, 'state_5.sqlite'));
  db.exec('PRAGMA journal_mode=WAL; CREATE TABLE threads (id TEXT, rollout_path TEXT, cwd TEXT, title TEXT, created_at INTEGER, updated_at INTEGER, source TEXT)');
  const thread = db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?)');
  thread.run(id(5), rollout, `\\\\?\\${beta}`, 'Add the holes\nand more', 100, 200, 'cli');
  thread.run(id(6), path.join(codex, 'sessions', 'packed.jsonl'), beta, 'An old one', 10, 20, 'vscode');
  thread.run(id(7), rollout, beta, '', 100, 200, '{"subagent":{"thread_spawn":{}}}');
  db.close();

  // Antigravity: one list in the app's folder and a copy in the command line's, and a transcript per newer conversation.
  const summaries = (app, extra) => {
    const list = new DatabaseSync(path.join(folder('home', '.gemini', app), 'conversation_summaries.db'));
    list.exec(`PRAGMA journal_mode=WAL; CREATE TABLE conversation_summaries (conversation_id TEXT, title TEXT, preview TEXT, last_modified_time datetime, workspace_uris TEXT, status TEXT, nesting_depth INTEGER, app_data_dir TEXT${extra})`);
    const add = list.prepare(`INSERT INTO conversation_summaries (conversation_id, title, preview, last_modified_time, workspace_uris, status, nesting_depth, app_data_dir) VALUES (?, ?, ?, ?, ?, ?, ?, 'antigravity')`);
    const uris = JSON.stringify([pathToFileURL(alpha).href]);
    add.run(id(8), '', 'Model the bracket', '2026-12-26T23:27:35Z', uris, app === 'antigravity' ? 'CASCADE_RUN_STATUS_IDLE' : '', 0);
    add.run(id(9), 'An older talk', 'x', '2026-05-01T00:00:00Z', uris, app === 'antigravity' ? 'CASCADE_RUN_STATUS_IDLE' : '', 0);
    add.run(id(10), '', 'A subagent', '2026-12-26T23:27:35Z', uris, '', 1);
    list.close();
  };
  summaries('antigravity', '');
  summaries('antigravity-cli', ', has_waiting_steps numeric');
  const transcript = jsonl(path.join(folder('home', '.gemini', 'antigravity', 'brain', id(8), '.system_generated', 'logs'), 'transcript.jsonl'), turn('USER_INPUT'), turn('PLANNER_RESPONSE', update));

  let arrived = () => {};
  const until = async (check) => {
    for (let list; !check((list = await new Promise((resolve) => (arrived = resolve)))); );
  };
  const short = (list) => Object.fromEntries(list.map((s) => [`${s.agent} ${Number(s.id.slice(-2))}`, `${path.basename(s.cwd)}, ${s.title}, ${s.state}, ${s.steps.map((step) => step.state).join(' ')}`]));
  const folders = [codex, path.join(where.home, '.gemini', 'antigravity')].map((dir) => [dir, fs.statSync(dir).mtimeMs]);
  const first = await watch(where, (list) => arrived(list));
  assert.deepEqual(short(first), {
    'claude 1': 'alpha, Build the thing, working, doing todo todo',
    'claude 4': 'beta, , done, done doing todo',
    'claude 12': 'alpha, Across two pieces, , ',
    'codex 5': 'beta, Add the holes, working, ',
    'codex 6': 'beta, An old one, done, ', // Its record is packed away, so the session has ended.
    'gemini 8': 'alpha, Model the bracket, working, done doing todo',
    'gemini 9': 'alpha, An older talk, done, ', // No transcript, so only the state of its list.
  });
  assert.equal(first.find((s) => s.agent === 'codex' && s.id === id(5)).started, 100000);
  assert.ok(first.every((s) => s.time > 0));
  // SQLite makes a "-shm" file beside a database that it only reads. This reading makes no file in an agent's folder, not even for a moment.
  for (const [dir, time] of folders) assert.equal(fs.statSync(dir).mtimeMs, time, `a file was made or deleted in ${dir}`);
  assert.deepEqual(fs.readdirSync(codex).sort(), ['sessions', 'state_5.sqlite']);
  assert.deepEqual(fs.readdirSync(path.join(where.home, '.gemini', 'antigravity')).sort(), ['brain', 'conversation_summaries.db']);

  // What the agents write next arrives without a new call.
  const find = (list, agent, n) => list.find((s) => s.agent === agent && s.id === id(n));
  fs.appendFileSync(live, JSON.stringify(plan({ advance: true })) + '\n' + JSON.stringify(ended) + '\n');
  await until((list) => find(list, 'claude', 1).state === 'done');
  assert.equal(short(await watch(where))['claude 1'], 'alpha, Build the thing, done, done doing todo');
  fs.appendFileSync(rollout, JSON.stringify(event('task_complete')) + '\n');
  await until((list) => find(list, 'codex', 5).state === 'done');
  fs.appendFileSync(transcript, JSON.stringify(turn('PLANNER_RESPONSE', { name: 'ask_question', args: {} })) + '\n');
  await until((list) => find(list, 'gemini', 8).state === 'needs');
  // Half a line is not read until its other half is there.
  const half = JSON.stringify(turn('PLANNER_RESPONSE'));
  fs.appendFileSync(transcript, JSON.stringify(turn('GENERIC')) + '\n' + half.slice(0, 20));
  await until((list) => find(list, 'gemini', 8).state === 'working');
  fs.appendFileSync(transcript, half.slice(20) + '\n');
  await until((list) => find(list, 'gemini', 8).state === 'done');
  // A session that starts while the app is open is listed.
  const begun = claude(beta, 11, prompt);
  await until((list) => find(list, 'claude', 11)?.state === 'working');
  // And one whose record is deleted is gone.
  fs.rmSync(begun);
  await until((list) => !find(list, 'claude', 11));
  // While a subagent of Claude writes its own record, its session counts as written to.
  const was = find(await watch(where), 'claude', 1).time;
  const helpers = path.join(path.dirname(live), id(1), 'subagents');
  fs.mkdirSync(helpers, { recursive: true });
  jsonl(path.join(helpers, 'agent-a1b2.jsonl'), prompt);
  await until((list) => find(list, 'claude', 1).time > was);
  // Antigravity's list is all there is to read of a conversation without a transcript.
  const list = new DatabaseSync(path.join(where.home, '.gemini', 'antigravity-cli', 'conversation_summaries.db'));
  list.prepare('UPDATE conversation_summaries SET has_waiting_steps = 1 WHERE conversation_id = ?').run(id(9));
  // Antigravity still has its list open here, so the change is in the "-wal" file beside it and not yet in the database itself.
  await until((list) => find(list, 'gemini', 9).state === 'needs');
  // After the answer both lists say that it runs again, and the conversation waits no longer.
  const running = new DatabaseSync(path.join(where.home, '.gemini', 'antigravity', 'conversation_summaries.db'));
  running.prepare("UPDATE conversation_summaries SET status = 'CASCADE_RUN_STATUS_RUNNING' WHERE conversation_id = ?").run(id(9));
  running.close();
  list.prepare('UPDATE conversation_summaries SET has_waiting_steps = 0 WHERE conversation_id = ?').run(id(9));
  await until((list) => find(list, 'gemini', 9).state === '');
  list.close();
});
