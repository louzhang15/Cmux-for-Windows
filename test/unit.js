const test = require('node:test');
const assert = require('node:assert');
const Lib = require('../lib');

const leaf = (id) => ({ id, kind: 'shell' });

test('split, find neighbours and remove', () => {
  let t = Lib.split(leaf('a'), 'a', 'row', leaf('b'));
  t = Lib.split(t, 'b', 'col', leaf('c'));
  assert.deepEqual(Lib.leaves(t).map((p) => p.id), ['a', 'b', 'c']);
  assert.deepEqual(Lib.rects(t).panes[2], { id: 'c', x: 0.5, y: 0.5, w: 0.5, h: 0.5 });
  assert.equal(Lib.neighbour(t, 'a', 'ArrowRight'), 'b');
  assert.equal(Lib.neighbour(t, 'c', 'ArrowUp'), 'b');
  assert.equal(Lib.neighbour(t, 'c', 'ArrowLeft'), 'a');
  assert.equal(Lib.neighbour(t, 'a', 'ArrowLeft'), undefined);
  assert.deepEqual(Lib.leaves(Lib.remove(t, 'b')).map((p) => p.id), ['a', 'c']);
  assert.equal(Lib.remove(leaf('a'), 'a'), null);
});

test('the microphone is cut into phrases at the pauses', () => {
  const rate = 16000;
  const block = (loud) => Float32Array.from({ length: 512 }, (_, i) => loud * Math.sin(i / 3));
  const cut = Lib.phrases(rate);
  const feed = (loud, seconds) => Array.from({ length: Math.round((seconds * rate) / 512) }, () => cut.push(block(loud))).flat();
  assert.deepEqual(feed(0.002, 1), [], 'a quiet room is no phrase');
  assert.equal(cut.current(), null, 'no phrase is being said in a quiet room');
  assert.deepEqual(feed(0.2, 1.5), [], 'a phrase is not cut while it is said');
  // The phrase so far, for words that appear while it is said: 1.5 s of speech and the 0.3 s kept before it.
  assert.ok(Math.abs(cut.current().length / rate - 1.8) < 0.1, `${cut.current().length / rate} s`);
  const [phrase, ...more] = feed(0.002, 1);
  // 1.5 s of speech, 0.3 s kept before it and the 0.7 s pause that ended it.
  assert.ok(Math.abs(phrase.length / rate - 2.5) < 0.1, `${phrase.length / rate} s`);
  assert.deepEqual(more, []);
  assert.equal(cut.current(), null, 'the phrase has ended');
  assert.deepEqual(feed(0.2, 0.1).concat(feed(0.002, 1)), [], 'a click is not a phrase');
  feed(0.2, 1);
  assert.ok(Math.abs(cut.flush().length / rate - 1.3) < 0.1, 'stopping hands over the phrase being said');
  assert.equal(cut.flush(), null);
  // Speech without a pause is cut at 20 seconds, so the recognizer never gets more than it can take.
  assert.equal(feed(0.2, 21).length, 1);
  assert.equal(Lib.spokenWords(' Add four holes. [BLANK_AUDIO] '), 'Add four holes.');
  assert.equal(Lib.spokenWords(' (keyboard clicking)'), '');
  assert.equal(Lib.spokenWords(' Use f(x) here.'), 'Use f(x) here.');
});

test('open projects share the window, and the arrow keys cross from one project to the next', () => {
  assert.deepEqual(Lib.cells(0), []);
  assert.deepEqual(Lib.cells(1), [{ x: 0, y: 0, w: 1, h: 1 }]);
  assert.deepEqual(Lib.cells(2).map((c) => `${c.x} ${c.w} ${c.h}`), ['0 0.5 1', '0.5 0.5 1']);
  // Five projects: three in the first row, and the last two share the whole second row.
  assert.deepEqual(Lib.cells(5).map((c) => [c.x, c.y, c.w, c.h].map((n) => +n.toFixed(3)).join(' ')), ['0 0 0.333 0.5', '0.333 0 0.333 0.5', '0.667 0 0.333 0.5', '0 0.5 0.5 0.5', '0.5 0.5 0.5 0.5']);
  const [left, right] = Lib.cells(2);
  const placed = { panes: [], bars: [] };
  Lib.rects(Lib.split(leaf('a'), 'a', 'col', leaf('b')), left, placed);
  Lib.rects(leaf('c'), right, placed);
  assert.equal(Lib.neighbour(null, 'b', 'ArrowRight', placed.panes), 'c');
  assert.equal(Lib.neighbour(null, 'c', 'ArrowLeft', placed.panes), 'a');
  assert.equal(Lib.neighbour(null, 'gone', 'ArrowLeft', placed.panes), undefined);
});

test('Claude events map to a status', () => {
  const s = (ev, current) => Lib.claudeStatus(ev, current);
  assert.equal(s({ hook_event_name: 'UserPromptSubmit', prompt: 'hi' }).state, 'working');
  assert.equal(s({ hook_event_name: 'PermissionRequest', tool_name: 'Bash' }).state, 'needs');
  assert.equal(s({ hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion' }).state, 'needs');
  assert.equal(s({ hook_event_name: 'PostToolUse', tool_name: 'Bash' }, 'needs').state, 'working');
  assert.equal(s({ hook_event_name: 'PostToolUse', tool_name: 'Bash', agent_id: 'x' }, 'needs'), null);
  assert.equal(s({ hook_event_name: 'Notification', notification_type: 'idle_prompt', message: 'm' }), null);
  assert.equal(s({ hook_event_name: 'Notification', notification_type: 'permission_prompt' }, 'needs'), null);
  assert.equal(s({ hook_event_name: 'Stop' }).state, 'done');
});

test('only real notifications count', () => {
  assert.equal(Lib.oscMessage(9, 'Approval requested'), 'Approval requested');
  assert.equal(Lib.oscMessage(9, '4;3;'), null);
  assert.equal(Lib.oscMessage(9, '9;C:\\code'), null);
  assert.equal(Lib.oscMessage(777, 'notify;Title;Body'), 'Title: Body');
  assert.equal(Lib.oscMessage(99, 'i=1;Hello'), 'Hello');
});

test('a pane keeps what its agent works on, for a start after the window was closed', () => {
  const asked = Lib.task('working', 'Add a cart', undefined);
  assert.deepEqual(asked, { state: 'working', text: 'Add a cart' });
  assert.deepEqual(Lib.task('needs', 'Permission needed: Bash', asked), { state: 'needs', text: 'Add a cart' });
  assert.deepEqual(Lib.task('working', Lib.NOTES.wrapUp, asked), asked, 'a note of this app is no new task');
  assert.deepEqual(Lib.task('working', undefined, undefined), { state: 'working', text: '' });
  assert.equal(Lib.task('done', 'Finished', asked), undefined);
  assert.equal(Lib.task(null, '', asked), undefined);
  assert.doesNotMatch(Lib.NOTES.goOn, /['"%&|<>^]/, 'it is part of a command line');
  assert.ok(Object.values(Lib.NOTES).every((note) => note.length < 200 && !note.includes('\n')), 'a hook reports the whole note');
});

test('a finished turn and a question are told apart', () => {
  assert.equal(Lib.noticeState('Approval requested: npm install'), 'needs');
  assert.equal(Lib.noticeState('Waiting for you'), 'needs');
  assert.equal(Lib.noticeState('Added the login page.'), 'done');
});

test('address bar text', () => {
  assert.equal(Lib.parseUrl('localhost:3000/x'), 'http://localhost:3000/x');
  assert.equal(Lib.parseUrl('github.com'), 'https://github.com');
  assert.equal(Lib.parseUrl('two words'), 'https://www.google.com/search?q=two%20words');
  assert.equal(Lib.parseUrl('javascript:alert(1)').startsWith('https://www.google.com/'), true);
});

test('files that a pane can show are found in a line of output', () => {
  const folder = 'C:\\Users\\z\\Personal Apps\\arm (2)';
  const found = (line) => line.match(Lib.workPaths(folder));
  assert.deepEqual(found('made cad/arm.step and C:\\out\\b.STL, not notes.txt'), ['cad/arm.step', 'C:\\out\\b.STL']);
  assert.deepEqual(found(`Wrote ${folder}\\site\\a.html.`), [`${folder}\\site\\a.html`], "the project's own folder may have spaces");
  assert.deepEqual(found('see "b.svg" (c.png), http://localhost:3000/index.html'), ['b.svg', 'c.png'], 'a web address is no file');
});

test('the view of all terminals picks the columns that keep the tiles largest', () => {
  const tile = { w: 800, h: 600 };
  assert.equal(Lib.grid([tile], 1600, 900, 10, 24).cols, 1);
  assert.equal(Lib.grid([tile, tile], 1600, 900, 10, 24).cols, 2);
  assert.equal(Lib.grid([tile, tile, tile, tile], 1600, 900, 10, 24).cols, 2);
  assert.equal(Lib.grid([tile, tile, tile, tile, tile], 1600, 900, 10, 24).cols, 3);
  const { cellW, cellH } = Lib.grid([tile, tile, tile, tile], 1600, 900, 10, 24);
  assert.deepEqual([cellW, cellH], [795, 445]);
});

test('ports of a pane include the processes it started', () => {
  const procs = [[10, 1], [11, 10], [12, 11], [20, 1], [21, 20]];
  const listeners = [[5173, 12], [3000, 10], [3000, 11], [8080, 21], [445, 4]];
  assert.deepEqual(Lib.ports([10], procs, listeners), [3000, 5173]);
  assert.deepEqual(Lib.ports([10, 20], procs, listeners), [3000, 5173, 8080]);
  assert.deepEqual(Lib.ports([], procs, listeners), []);
});

test('projects sort by last opened, last pushed and name', () => {
  const dates = { 'C:\\w\\beta': { used: 5, pushed: 1 }, 'C:\\w\\Alpha': { used: 1, pushed: 9 }, 'C:\\w\\gamma': { used: 0, pushed: 0 } };
  const folders = ['C:\\w\\beta', 'C:\\w\\gamma', 'C:\\w\\Alpha'];
  const names = (by, opened) => Lib.sortProjects(folders, by, dates, opened).map((f) => f.split('\\').pop()).join(' ');
  assert.equal(names('opened'), 'beta Alpha gamma');
  assert.equal(names('opened', { 'C:\\w\\gamma': 7 }), 'gamma beta Alpha', 'opening a folder in this app counts');
  assert.equal(names('pushed'), 'Alpha beta gamma');
  assert.equal(names('recent'), 'Alpha beta gamma', 'the latest of opened and pushed');
  assert.equal(names('recent', { 'C:\\w\\beta': 20 }), 'beta Alpha gamma');
  assert.equal(names('name'), 'Alpha beta gamma');
  assert.equal(Lib.sortProjects(folders, 'pushed').join(), folders.join(), 'no dates yet: the order stays');
  const day = 86400000;
  assert.deepEqual([0, 9.5 * day, 8.9 * day, 7 * day, 10 * day - 90 * day, 10 * day - 800 * day].map((t) => Lib.ago(t, 10 * day)), ['', 'today', 'yesterday', '3 days ago', '3 months ago', '2 years ago']);
});

test('a new project goes where most projects are', () => {
  assert.equal(Lib.usualParent(['C:\\one', 'D:\\apps\\a', 'D:\\apps\\b']), 'D:\\apps\\');
  assert.equal(Lib.usualParent(['C:\\one']), 'C:\\');
  assert.equal(Lib.usualParent([]), undefined);
});

test('a session takes the state of its pane, and a record that says "working" counts for 5 minutes', () => {
  const min = 60000;
  const s = (state, age) => Lib.sessionState({ state, time: 100 * min - age * min }, undefined, 100 * min);
  assert.deepEqual([s('working', 4), s('working', 6), s('done', 6000), s('needs', 6000), s('', 0), s(undefined, 0)], ['working', '', 'done', 'needs', '', '']);
  assert.equal(Lib.sessionState({ state: 'done', time: 0 }, 'needs', 100 * min), 'needs', 'the pane that runs it knows better');
  assert.equal(Lib.sessionState({ state: 'done', time: 0 }, null, 100 * min), 'done', 'a pane without a state leaves the record its say');
  assert.deepEqual([0.5, 5, 59, 60, 150, 1439, 1440, 3 * 1440].map((age) => Lib.since(10000 * min - age * min, 10000 * min)), ['now', '5 min ago', '59 min ago', '1 h ago', '2 h ago', '23 h ago', 'yesterday', '3 days ago']);
  assert.equal(Lib.since(0, 10000 * min), '');
});

test('a pane runs the session it names, and a Codex or Gemini pane the newest one written since it started', () => {
  const session = (agent, id, cwd, time) => ({ agent, id, cwd, time });
  const sessions = [
    session('claude', 'c1', 'C:\\w\\arm', 50),
    session('codex', 'c1', 'C:\\w\\arm', 60), // the same id under another agent
    session('codex', 'x1', 'C:\\w\\arm', 90),
    session('codex', 'x2', 'C:\\w\\arm', 120),
    session('codex', 'x3', 'C:\\w\\other', 130),
    session('gemini', 'g1', 'c:\\W\\ARM', 110),
    session('claude', 'c2', 'C:\\w\\arm', 140),
  ];
  const pane = (id, kind, started, sessionId, cwd = 'C:\\w\\arm') => ({ id, kind, cwd, sessionId, started });
  const runs = (panes) => [...Lib.sessionPanes(sessions, panes)].map(([s, id]) => `${s.agent} ${s.id}=${id}`).sort().join();
  assert.equal(runs([pane('p1', 'claude', 100, 'c1')]), 'claude c1=p1');
  assert.equal(runs([pane('p1', 'claude', 100)]), '', 'Claude names its session itself, so none is guessed for it');
  assert.equal(runs([pane('p1', 'codex', 100)]), 'codex x2=p1', 'the newest one of this agent and folder');
  assert.equal(runs([pane('p1', 'codex', 121)]), '', 'nothing was written since the pane started');
  assert.equal(runs([pane('p1', 'gemini', 100)]), 'gemini g1=p1', 'folders are compared without case');
  // The pane that names x2 keeps it, so the second Codex pane of the folder gets the next one.
  assert.equal(runs([pane('p1', 'codex', 80), pane('p2', 'codex', 80, 'x2')]), 'codex x1=p1,codex x2=p2');
  assert.equal(runs([pane('p1', 'codex', 80), pane('p2', 'codex', 80)]), 'codex x1=p2,codex x2=p1', 'one session per pane');
});

test('the progress tree groups sessions by project, sums their steps and filters by state', () => {
  const steps = (...states) => states.map((state) => ({ text: state, state }));
  const sessions = [
    { agent: 'claude', id: 'a', cwd: 'C:\\w\\arm', time: 10, state: 'done', steps: steps('done', 'done') },
    { agent: 'codex', id: 'b', cwd: 'c:\\w\\ARM', time: 30, state: 'working', steps: steps('done', 'doing', 'todo') },
    { agent: 'gemini', id: 'c', cwd: 'C:\\w\\base', time: 20, state: 'needs', steps: [] },
    { agent: 'claude', id: 'd', cwd: 'C:\\w\\base', time: 5, state: '', steps: steps('todo') },
  ];
  const shape = (filter) => Lib.progressTree(sessions, ['C:\\w\\empty', 'C:\\w\\arm'], filter)
    .map((p) => `${p.cwd} ${p.state} ${p.needs} ${p.done}/${p.total}: ${p.sessions.map((s) => `${s.id} ${s.done}/${s.total}`).join(', ')}`);
  assert.deepEqual(shape(''), [
    'C:\\w\\arm working 0 3/5: b 1/3, a 2/2', // one project under two spellings, its newest session first
    'C:\\w\\base needs 1 0/1: c 0/0, d 0/1',
    'C:\\w\\empty  0 0/0: ', // an open project without a session is listed too
  ]);
  assert.deepEqual(shape('working'), ['C:\\w\\arm working 0 1/3: b 1/3']);
  assert.deepEqual(shape('needs'), ['C:\\w\\base needs 1 0/0: c 0/0']);
  assert.deepEqual(shape('done'), ['C:\\w\\arm done 0 2/2: a 2/2']);
  assert.deepEqual(Lib.progressTree([], [], ''), []);
});

test('a narrow terminal gets smaller letters', () => {
  assert.deepEqual([300, 480, 530, 580, 624, 1400].map(Lib.fontSize), [10, 10, 11, 12, 13, 13]);
});

test('a new agent goes to the largest pane, halved along its longer side', () => {
  const tree = { dir: 'row', ratio: 0.3, a: { id: 'a', kind: 'claude' }, b: { id: 'b', kind: 'codex' } };
  assert.deepEqual(Lib.roomiest(tree, 1000, 1000), { id: 'b', dir: 'col' });
  assert.deepEqual(Lib.roomiest(tree, 2400, 800), { id: 'b', dir: 'row' });
});

test('tasks come waiting first, and sessions go under the copy they ran in', () => {
  const at = 'C:\\w\\front';
  const sessions = [
    { id: 'old', state: 'working', started: 1 },
    { id: 'new', state: 'working', started: 5, copy: 'front', folder: 'c:\\w\\FRONT\\app' },
    { id: 'asks', state: 'needs', started: 2 },
    { id: 'over', state: 'done', copy: 'gone', folder: 'C:\\w\\gone' },
  ];
  assert.deepEqual(Lib.tasks(sessions).map((s) => s.id), ['asks', 'new', 'old']);
  const copies = [{ dir: at, name: 'front' }, { dir: 'C:\\w\\back', name: 'back' }];
  assert.deepEqual(Lib.branches(sessions, copies).map((b) => `${b.name}: ${b.sessions.map((s) => s.id)}`), [': old,asks', 'front: new', 'back: ', 'gone: over']);
  assert.equal(Lib.copyOf(copies, 'C:\\w\\front-2'), undefined, 'a longer name is another folder');
});

test('a new session belongs to the pane that Enter was pressed in, or to none when two fit', () => {
  const pane = (id, sent) => ({ id, kind: 'codex', cwd: 'C:\\w', started: 1000, sent });
  const session = { agent: 'codex', cwd: 'c:\\W', started: 60000 };
  assert.equal(Lib.newSessionPane(session, [pane('a', 20000), pane('b', 59000)], 61000), 'b');
  assert.equal(Lib.newSessionPane(session, [pane('a', 58000), pane('b', 59000)], 61000), undefined);
});

test('times, shortcuts and page errors in words', () => {
  assert.deepEqual([30, 240, 7300].map((s) => Lib.lasting(0, s * 1000)), ['now', 'for 4 min', 'for 2 h']);
  // A Russian keyboard writes another letter on the W key, and a French one another sign on the 1 key.
  assert.deepEqual([{ key: 'Ц', code: 'KeyW' }, { key: '&', code: 'Digit1' }, { key: 'Q', code: 'KeyA' }].map(Lib.key), ['w', '1', 'q']);
  assert.match(Lib.pageError('ERR_CONNECTION_REFUSED', 'http://localhost:5173/'), /^Nothing answers at http:\/\/localhost:5173\/\. Check/);
  assert.match(Lib.pageError('ERR_ABORTED', 'http://x/'), /did not open: ERR_ABORTED$/);
});
