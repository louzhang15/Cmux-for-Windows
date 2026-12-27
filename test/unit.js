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

test('a narrow terminal gets smaller letters', () => {
  assert.deepEqual([300, 480, 530, 580, 624, 1400].map(Lib.fontSize), [10, 10, 11, 12, 13, 13]);
});
