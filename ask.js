// Asks another program one question, with a time limit.
const { exec, execFile } = require('child_process');

// exec's own time limit ends only the shell, and the program it started runs on. This one ends both.
// Windows also looks for a program in the current folder first, so a repository with its own gh.cmd would run that. The variable turns this off.
function ask(command, ms, options, done) {
  const env = { ...process.env, NoDefaultCurrentDirectoryInExePath: '1' };
  const p = exec(command, { windowsHide: true, env, ...options }, (err, out) => {
    clearTimeout(timer);
    done(err, out);
  });
  const timer = setTimeout(() => execFile('taskkill', ['/pid', String(p.pid), '/t', '/f'], { windowsHide: true }, () => {}), ms);
  return p;
}

module.exports = { ask };
