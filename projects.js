// The folders the agents have worked in, from any terminal: their desktop apps, an editor or a shell.
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { fileURLToPath } = require('url');
const { inside, isFolder, list, readJson } = require('./skills');

// Claude keeps a folder's sessions under the folder's path, with every other character turned into "-".
const sessionFolder = (cwd) => cwd.replace(/[^a-zA-Z0-9]/g, '-');

// Where this app keeps the copies of projects that agents work in, outside the projects and outside OneDrive.
const copiesFolder = (home) => path.join(home, '.cmux-win', 'worktrees');

// The project that a folder belongs to: {cwd, copy}. A copy made by git (a worktree) that lives in this app's folder, or inside
// the project as Claude's own do, is part of that project, and `copy` is its name. Any other folder is its own project.
function projectOf(cwd, home) {
  for (let dir = cwd; ; dir = path.dirname(dir)) {
    const git = path.join(dir, '.git');
    const stat = fs.statSync(git, { throwIfNoEntry: false });
    if (stat?.isFile()) {
      const main = /^gitdir: (.+?)[\\/]\.git[\\/]worktrees[\\/][^\\/]+\s*$/.exec(fs.readFileSync(git, 'utf8'))?.[1];
      const root = main && path.resolve(dir, main);
      if (!root || !isFolder(root) || !(inside(root, dir) || inside(copiesFolder(home), dir))) return { cwd };
      const project = path.join(root, path.relative(dir, cwd));
      return { cwd: fs.realpathSync.native(isFolder(project) ? project : root), copy: path.basename(dir) };
    }
    if (stat || path.dirname(dir) === dir) return { cwd };
  }
}

// Windows takes about 20 seconds to give up on a network folder that is offline, and every terminal would stand still for that long.
// So such a folder is asked about in the background, and it counts as absent until it has answered.
const network = new Map(); // folder -> {at, there}
function answers(cwd) {
  if (!/^[\\/]{2}/.test(cwd)) return true;
  const known = network.get(cwd);
  if (known && Date.now() - known.at < 300000) return known.there;
  const next = { at: Date.now(), there: known?.there || false };
  network.set(cwd, next);
  fs.promises.stat(cwd).then(() => (next.there = true), () => (next.there = false));
  return next.there;
}

function start(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(65536);
    return buffer.toString('utf8', 0, fs.readSync(fd, buffer, 0, buffer.length, 0));
  } finally {
    fs.closeSync(fd);
  }
}

// The rows of a query on another program's SQLite file. The query runs on a copy in the temporary folder,
// because SQLite writes a "-shm" file beside a database even when it only reads it.
function rows(file, sql) {
  const { DatabaseSync } = require('node:sqlite');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmux-win-read-'));
  try {
    const copy = path.join(dir, 'copy.sqlite');
    fs.copyFileSync(file, copy);
    // What the program has written but not yet moved into the database itself.
    // shortcut: a program that writes between the two copies makes this one reading fail or miss its newest rows, and the caller's next reading is whole again.
    if (fs.existsSync(`${file}-wal`)) fs.copyFileSync(`${file}-wal`, `${copy}-wal`);
    const db = new DatabaseSync(copy);
    try {
      return db.prepare(sql).all();
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// The project folder that one of Claude's session folders belongs to. A session file names it in "cwd".
function claudeFolder(dir, files) {
  // A session that moved into the folder later starts with another "cwd", so older files get a turn too.
  for (const file of files) {
    const cwds = [...start(file).matchAll(/"cwd":("(?:[^"\\]|\\.)*")/g)].map((m) => JSON.parse(m[1]));
    const cwd = cwds.find((c) => sessionFolder(c) === path.basename(dir));
    if (cwd) return cwd;
  }
}

// Codex's app and its command line both record their sessions and projects in state_<version>.sqlite. The newest one counts.
function codexState(codex) {
  const version = (file) => Number(/^state_(\d+)\.sqlite$/.exec(path.basename(file))?.[1]);
  return list(codex).filter(version).sort((a, b) => version(a) - version(b)).pop();
}

// Newest session of any agent first. Folders without a recorded session come last.
const knownProjects = (where) => projectTimes(where).map(([cwd]) => cwd);

// [folder, time of its newest session or 0], in that order.
function projectTimes({ home, localAppData, appData }) {
  const stored = path.join(home, '.claude', 'projects');
  const codex = path.join(home, '.codex');
  const sessions = (dir) =>
    list(dir)
      .filter((file) => file.endsWith('.jsonl'))
      .map((file) => ({ file, time: fs.statSync(file).mtimeMs }))
      .sort((a, b) => b.time - a.time);
  const found = new Map(); // folder -> time of its newest session
  const add = (cwd, time = 0) => {
    if (!answers(cwd) || !isFolder(cwd)) return;
    const real = fs.realpathSync.native(cwd); // "c:/x" and "C:\X" are one folder
    // Claude's own scratch folders and the temporary folders are in the local app data folder. Codex keeps its working copies in its own.
    if (inside(localAppData, real) || inside(codex, real)) return;
    const project = projectOf(real, home).cwd; // work in a copy is work on the project
    found.set(project, Math.max(time, found.get(project) || 0));
  };
  for (const cwd of Object.keys(readJson(path.join(home, '.claude.json')).projects || {})) {
    add(cwd, sessions(path.join(stored, sessionFolder(cwd)))[0]?.time);
  }
  // .claude.json misses some folders that have sessions. A session file names its folder in "cwd".
  for (const dir of list(stored)) {
    const files = sessions(dir);
    const cwd = claudeFolder(dir, files.map(({ file }) => file));
    if (cwd) add(cwd, files[0].time);
  }
  // One unreadable record must not hide the other tools' folders.
  const each = (source) => {
    try {
      source();
    } catch {}
  };
  // Codex names every folder it was trusted in as a [projects.'<folder>'] table.
  each(() => {
    const config = fs.readFileSync(path.join(codex, 'config.toml'), 'utf8');
    for (const [, plain, quoted] of config.matchAll(/^\[projects\.(?:'([^'\n]*)'|("(?:[^"\\\n]|\\.)*"))\]/gm)) add(plain ?? JSON.parse(quoted));
  });
  const state = codexState(codex);
  for (const sql of [
    'SELECT cwd AS folder, max(updated_at) * 1000 AS time FROM threads GROUP BY cwd',
    'SELECT path AS folder, created_at_ms AS time FROM project_roots JOIN projects ON id = project_id',
  ]) {
    each(() => {
      for (const { folder, time } of rows(state, sql)) add(folder.replace(/^\\\\\?\\/, ''), time);
    });
  }
  // The Antigravity app and its command line record the folders of each conversation as file: addresses.
  for (const app of ['antigravity', 'antigravity-cli']) {
    each(() => {
      for (const { folders, time } of rows(path.join(home, '.gemini', app, 'conversation_summaries.db'), 'SELECT workspace_uris AS folders, last_modified_time AS time FROM conversation_summaries')) {
        for (const address of JSON.parse(folders || '[]')) if (address.startsWith('file:')) add(fileURLToPath(address), Date.parse(time) || 0);
      }
    });
  }
  // Its editor, the older app, keeps the folders it has opened here.
  each(() => {
    const storage = readJson(path.join(appData, 'Antigravity', 'User', 'globalStorage', 'storage.json'));
    for (const address of Object.keys(storage.profileAssociations.workspaces)) if (address.startsWith('file:')) add(fileURLToPath(address));
  });
  // The folder an agent was started in often holds the repositories themselves, one level down.
  for (const dir of [...found.keys()]) {
    for (const child of list(dir)) if (fs.existsSync(path.join(child, '.git'))) add(child);
  }
  return [...found].sort((a, b) => b[1] - a[1]);
}

// When the newest commit that a folder's repository has on its remote was made, as ms, or 0.
// It reads what the last push or fetch left on this computer, so it needs no network.
// shortcut: this is the newest remote commit's date, which is the push date unless old commits were pushed late.
const pushed = (cwd) =>
  new Promise((resolve) => {
    execFile('git', ['-C', cwd, 'for-each-ref', '--sort=-committerdate', '--count=1', '--format=%(committerdate:unix)', 'refs/remotes'], { windowsHide: true, timeout: 8000 }, (err, out) =>
      resolve(err ? 0 : Number(out.trim()) * 1000 || 0));
  });

const run = (file, args, timeout) =>
  new Promise((resolve) => execFile(file, args, { windowsHide: true, timeout }, (err, out) => resolve(err ? '' : out.trim())));

// The user's own repositories as GitHub lists them: [{nameWithOwner, pushedAt}]. Empty without the gh program, its sign-in or the network.
// gh uses the sign-in it already has. Asked at most once a minute.
let asked = { at: 0, repos: [] };
async function githubRepos() {
  if (Date.now() - asked.at > 60000) {
    let repos = [];
    try {
      repos = JSON.parse(await run('gh', ['repo', 'list', '--limit', '500', '--json', 'nameWithOwner,pushedAt'], 15000));
    } catch {}
    if (repos.length) asked = { at: Date.now(), repos };
    else return asked.repos;
  }
  return asked.repos;
}

// "owner/name" in lower case for a GitHub address in either form, or ''.
const repoOf = (url) => (/github\.com[:/]([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/i.exec(url)?.[1] || '').toLowerCase();

// Gives each GitHub repository one folder: {folder: {repo, pushed}}.
// origins is [[folder, address of its origin]]. A repository with several copies gets the copy
// whose parent folder holds the most repositories, which is where the user keeps their projects.
function matchRepos(repos, origins) {
  const known = new Map(repos.map((r) => [r.nameWithOwner.toLowerCase(), r]));
  const copies = origins.map(([cwd, url]) => [cwd, known.get(repoOf(url))]).filter(([, repo]) => repo);
  const crowd = new Map();
  for (const [cwd] of copies) crowd.set(path.dirname(cwd), (crowd.get(path.dirname(cwd)) || 0) + 1);
  const best = new Map();
  for (const [cwd, repo] of copies) {
    const now = best.get(repo);
    if (!now || crowd.get(path.dirname(cwd)) > crowd.get(path.dirname(now))) best.set(repo, cwd);
  }
  return Object.fromEntries([...best].map(([repo, cwd]) => [cwd, { repo: repo.nameWithOwner.split('/')[1], pushed: Date.parse(repo.pushedAt) || 0 }]));
}

// {folder: {used, pushed, repo}} for the project list. repo is the GitHub name of a folder that holds one of the user's repositories.
// Only folders with a .git are asked, eight at a time.
async function projectDates(where) {
  const times = projectTimes(where);
  const dates = Object.fromEntries(times.map(([cwd, used]) => [cwd, { used, pushed: 0 }]));
  const repos = times.map(([cwd]) => cwd).filter((cwd) => fs.existsSync(path.join(cwd, '.git')));
  const origins = [];
  const todo = [...repos];
  const worker = async () => {
    for (let cwd; (cwd = todo.pop()); ) {
      dates[cwd].pushed = await pushed(cwd);
      origins.push([cwd, await run('git', ['-C', cwd, 'config', '--get', 'remote.origin.url'], 8000)]);
    }
  };
  const [github] = await Promise.all([githubRepos(), ...Array.from({ length: 8 }, worker)]);
  origins.sort((a, b) => repos.indexOf(a[0]) - repos.indexOf(b[0])); // the workers finish in any order
  for (const [cwd, found] of Object.entries(matchRepos(github, origins))) Object.assign(dates[cwd], found);
  return dates;
}

// Makes the folder of a new project and returns its path. An existing folder is never touched.
async function createProject(parent, name) {
  if (/[<>:"/\\|?*\x00-\x1f]|[. ]$|^ |^$|^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)) {
    throw new Error('Windows does not allow that folder name. Leave out < > : " / \\ | ? * and a dot at the end.');
  }
  const cwd = path.join(parent, name);
  try {
    fs.mkdirSync(cwd);
  } catch (err) {
    if (err.code === 'EEXIST') throw new Error(`"${name}" already exists there. Pick another name, or open it from the project list.`);
    if (err.code === 'ENOENT') throw new Error(`The folder ${parent} is gone. Pick another place.`);
    throw err;
  }
  // The project list finds repositories, so the project is listed before an agent has worked in it. Without git it still opens.
  await run('git', ['init', '-q', cwd], 8000);
  // An empty first commit, so that a second agent can work in a copy from the start. Git refuses it until it knows the user's name.
  await run('git', ['-C', cwd, 'commit', '-q', '--allow-empty', '-m', 'Start the project'], 8000);
  return cwd;
}

module.exports = { answers, createProject, knownProjects, projectDates, matchRepos, claudeFolder, codexState, rows, projectOf, copiesFolder, inside };
