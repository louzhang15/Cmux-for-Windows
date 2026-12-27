// The folders the agents have worked in, from any terminal: their desktop apps, an editor or a shell.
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
function knownProjects({ home, localAppData, appData }) {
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
  return [...found].sort((a, b) => b[1] - a[1]).map(([cwd]) => cwd);
}

module.exports = { knownProjects };
