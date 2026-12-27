// The folders Claude Code has worked in, from any terminal: the desktop app, an editor or a shell.
const fs = require('fs');
const path = require('path');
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

// Newest session first. Folders without a stored session come last.
function claudeProjects({ home, localAppData }) {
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
  // The folder Claude was started in often holds the repositories themselves, one level down.
  for (const dir of [...found.keys()]) {
    for (const child of list(dir)) if (fs.existsSync(path.join(child, '.git'))) add(child);
  }
  return [...found].sort((a, b) => b[1] - a[1]).map(([cwd]) => cwd);
}

module.exports = { claudeProjects };
