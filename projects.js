// The folders the agents have worked in, from any terminal: their desktop apps, an editor or a shell.
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const { fileURLToPath } = require('url');
const { inside, isFolder, list, readJson } = require('./skills');

// Claude keeps a folder's sessions under the folder's path, with every other character turned into "-".
const sessionFolder = (cwd) => cwd.replace(/[^a-zA-Z0-9]/g, '-');

function start(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(65536);
    return buffer.toString('utf8', 0, fs.readSync(fd, buffer, 0, buffer.length, 0));
  } finally {
    fs.closeSync(fd);
  }
}

// Newest Claude session first. Folders without a stored Claude session come last.
const knownProjects = (where) => projectTimes(where).map(([cwd]) => cwd);

// [folder, time of its newest Claude session or 0], in that order.
function projectTimes({ home, localAppData, appData }) {
  const stored = path.join(home, '.claude', 'projects');
  const sessions = (dir) =>
    list(dir)
      .filter((file) => file.endsWith('.jsonl'))
      .map((file) => ({ file, time: fs.statSync(file).mtimeMs }))
      .sort((a, b) => b.time - a.time);
  const found = new Map(); // folder -> time of its newest session
  const add = (cwd, time = 0) => {
    if (!isFolder(cwd)) return;
    const real = fs.realpathSync.native(cwd); // "c:/x" and "C:\X" are one folder
    // Claude's own scratch folders and the temporary folders are in the local app data folder.
    if (!inside(localAppData, real)) found.set(real, Math.max(time, found.get(real) || 0));
  };
  for (const cwd of Object.keys(readJson(path.join(home, '.claude.json')).projects || {})) {
    add(cwd, sessions(path.join(stored, sessionFolder(cwd)))[0]?.time);
  }
  // .claude.json misses some folders that have sessions. A session file names its folder in "cwd".
  for (const dir of list(stored)) {
    const files = sessions(dir);
    // A session that moved into the folder later starts with another "cwd", so older files get a turn too.
    for (const { file } of files) {
      const cwds = [...start(file).matchAll(/"cwd":("(?:[^"\\]|\\.)*")/g)].map((m) => JSON.parse(m[1]));
      const cwd = cwds.find((c) => sessionFolder(c) === path.basename(dir));
      if (cwd) {
        add(cwd, files[0].time);
        break;
      }
    }
  }
  // One unreadable record must not hide the other tools' folders.
  const each = (source) => {
    try {
      source();
    } catch {}
  };
  // Codex names every folder it was trusted in as a [projects.'<folder>'] table.
  each(() => {
    const config = fs.readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8');
    for (const [, plain, quoted] of config.matchAll(/^\[projects\.(?:'([^'\n]*)'|("(?:[^"\\\n]|\\.)*"))\]/gm)) add(plain ?? JSON.parse(quoted));
  });
  // The Antigravity app keeps the folders it has opened as file: addresses.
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

module.exports = { knownProjects, projectDates, matchRepos };
