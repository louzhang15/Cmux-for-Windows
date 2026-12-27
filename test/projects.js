const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const { createProject, knownProjects, matchRepos } = require('../projects');

test('the folders the agents have worked in are listed, newest Claude session first', (t) => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cmux-win-projects-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const where = { home: path.join(root, 'home'), localAppData: path.join(root, 'local'), appData: path.join(root, 'roaming') };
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

  const [trusted, quoted, opened] = ['trusted by codex', 'quoted', 'opened in antigravity'].map((name) => folder('work', name));
  fs.writeFileSync(path.join(folder('home', '.codex'), 'config.toml'), [
    'model_reasoning_effort = "medium"',
    `[projects.'${trusted.toLowerCase()}']`,
    'trust_level = "trusted"',
    `[projects.${JSON.stringify(quoted)}]`,
    `[projects.'${path.join(root, 'deleted')}']`,
    `[projects.'${older}']`,
  ].join('\n'));
  const storage = { profileAssociations: { workspaces: { [pathToFileURL(opened).href]: 'x', 'vscode-remote://host/folder': 'x' } } };
  fs.writeFileSync(path.join(folder('roaming', 'Antigravity', 'User', 'globalStorage'), 'storage.json'), JSON.stringify(storage));

  assert.deepEqual(knownProjects(where), [moved, unlisted, newer, older, never, trusted, quoted, opened, repo]);
  // A broken record of one tool leaves the other tools' folders.
  fs.writeFileSync(path.join(where.appData, 'Antigravity', 'User', 'globalStorage', 'storage.json'), '{');
  assert.deepEqual(knownProjects(where), [moved, unlisted, newer, older, never, trusted, quoted, repo]);
});

test('projects recorded by the Codex and Antigravity apps are listed, newest session of any agent first', (t) => {
  const { DatabaseSync } = require('node:sqlite');
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cmux-win-records-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const folder = (...parts) => {
    const dir = path.join(root, ...parts);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  };
  const database = (file, ...statements) => {
    const db = new DatabaseSync(file);
    statements.forEach((sql) => db.exec(sql));
    db.close();
  };
  const [thread, empty, gemini, cli, old] = ['codex thread', 'codex project', 'gemini app', 'gemini cli', 'old version'].map((name) => folder('work', name));
  const copy = folder('home', '.codex', 'worktrees', 'copy');
  const threads = 'CREATE TABLE threads (cwd TEXT, updated_at INTEGER)';
  database(path.join(root, 'home', '.codex', 'state_9.sqlite'), threads, `INSERT INTO threads VALUES ('${old}', 9000)`);
  database(path.join(root, 'home', '.codex', 'state_10.sqlite'), threads,
    `INSERT INTO threads VALUES ('\\\\?\\${thread}', 100), ('\\\\?\\${thread}', 4000), ('${copy}', 5000)`,
    'CREATE TABLE projects (id TEXT, created_at_ms INTEGER)', 'CREATE TABLE project_roots (project_id TEXT, path TEXT)',
    "INSERT INTO projects VALUES ('p', 3000000)", `INSERT INTO project_roots VALUES ('p', '${empty}')`);
  // Antigravity writes the colon of the drive as %3A, and a conversation without a folder has no address.
  const address = (cwd) => JSON.stringify([pathToFileURL(cwd).href.replace(/^file:\/\/\/(\w):/, 'file:///$1%3A')]);
  const summaries = 'CREATE TABLE conversation_summaries (workspace_uris TEXT, last_modified_time TEXT)';
  database(path.join(folder('home', '.gemini', 'antigravity'), 'conversation_summaries.db'), summaries,
    `INSERT INTO conversation_summaries VALUES ('', '1970-01-01 02:00:00+00:00'), ('${address(gemini)}', '1970-01-01 01:23:20.1234567+00:00')`);
  database(path.join(folder('home', '.gemini', 'antigravity-cli'), 'conversation_summaries.db'), summaries,
    `INSERT INTO conversation_summaries VALUES ('${address(cli)}', '1970-01-01 00:33:20+00:00')`);
  const where = { home: path.join(root, 'home'), localAppData: path.join(root, 'local'), appData: path.join(root, 'roaming') };
  assert.deepEqual(knownProjects(where), [gemini, thread, empty, cli]);
});

test('a new project gets its own folder, and an existing one is left alone', async (t) => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cmux-win-new-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cwd = await createProject(root, 'Robot Arm v1.2');
  assert.equal(cwd, path.join(root, 'Robot Arm v1.2'));
  assert.ok(fs.existsSync(path.join(cwd, '.git')));
  fs.writeFileSync(path.join(cwd, 'notes.txt'), 'mine');
  await assert.rejects(createProject(root, 'robot arm V1.2'), /already exists/);
  assert.equal(fs.readFileSync(path.join(cwd, 'notes.txt'), 'utf8'), 'mine');
  for (const name of ['', '..', '../out', 'a\\b', 'C:x', 'what?', 'end.', 'NUL', 'com1.txt']) await assert.rejects(createProject(root, name), /does not allow/, name);
  await assert.rejects(createProject(path.join(root, 'gone'), 'x'), /is gone/);
  assert.deepEqual(fs.readdirSync(root), ['Robot Arm v1.2']);
});

test('each GitHub repository gets one folder, the copy that sits with the other projects', () => {
  const repos = [{ nameWithOwner: 'me/Turret', pushedAt: '2026-12-26T21:41:23Z' }, { nameWithOwner: 'me/Drone', pushedAt: '2026-12-01T00:00:00Z' }, { nameWithOwner: 'me/Empty', pushedAt: '' }];
  const found = matchRepos(repos, [
    ['C:\\old\\Turret', 'https://github.com/me/Turret.git'],
    ['C:\\apps\\Turret', 'https://github.com/ME/turret'],
    ['C:\\apps\\drone-copy', 'git@github.com:me/Drone.git'],
    ['C:\\apps\\theirs', 'https://github.com/other/Turret.git'],
    ['C:\\apps\\plain', ''],
  ]);
  assert.deepEqual(found, { 'C:\\apps\\Turret': { repo: 'Turret', pushed: Date.parse('2026-12-26T21:41:23Z') }, 'C:\\apps\\drone-copy': { repo: 'Drone', pushed: Date.parse('2026-12-01T00:00:00Z') } });
});
