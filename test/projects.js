const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { claudeProjects } = require('../projects');

test('the folders Claude has worked in are listed, newest session first', (t) => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cmux-win-projects-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const where = { home: path.join(root, 'home'), localAppData: path.join(root, 'local') };
  const folder = (...parts) => {
    const dir = path.join(root, ...parts);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  };
  const session = (cwd, age, text = JSON.stringify({ type: 'user', cwd }), name = 'one') => {
    const file = path.join(folder('home', '.claude', 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-')), `${name}.jsonl`);
    fs.writeFileSync(file, `{"type":"mode"}\n${text}\n`);
    fs.utimesSync(file, Date.now() / 1000 - age, Date.now() / 1000 - age);
  };
  const [older, newer, unlisted, never, moved, scratch] = ['older', 'new one', 'unlisted', 'never', 'moved'].map((name) => folder('work', name)).concat(folder('local', 'scratch'));
  folder('home');
  const known = [older, newer.toLowerCase().replace(/\\/g, '/'), never, scratch, path.join(root, 'deleted')];
  fs.writeFileSync(path.join(where.home, '.claude.json'), JSON.stringify({ projects: Object.fromEntries(known.map((cwd) => [cwd, {}])) }));
  session(older, 300);
  session(newer, 200);
  session(unlisted, 100); // Sessions exist, but .claude.json has no entry.
  session(scratch, 50);
  session(path.join(root, 'work', 'unreadable'), 10, 'not json');
  session(moved, 400);
  session(moved, 20, JSON.stringify({ type: 'user', cwd: scratch }), 'started in another folder');

  const repo = path.dirname(folder('work', 'older', 'repo', '.git'));
  folder('work', 'older', 'notes');

  assert.deepEqual(claudeProjects(where), [moved, unlisted, newer, older, never, repo]);
});
