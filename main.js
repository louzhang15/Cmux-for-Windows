const { app, BrowserWindow, Menu, Notification, clipboard, dialog, ipcMain, session, shell } = require('electron');
const { execFile } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const pty = require('node-pty');
const { shareSkills, listSkills } = require('./skills');
const { startDictation } = require('./voice');
const speech = require('./speech');
const { createProject, knownProjects, projectDates } = require('./projects');
const progress = require('./progress');
const models = require('./models');
const { agentModels, defaultModel } = require('./agentModels');
const { usage } = require('./usage');
const Lib = require('./lib');
const { APP_ID, icon, addToStartMenu } = require('./shortcut');

const AGENTS = {
  claude: {
    label: 'Claude Code',
    commands: ['claude'],
    install: 'npm install -g @anthropic-ai/claude-code',
    // --resume without an id opens Claude's own list of the folder's sessions.
    args: ({ sessionId, resume, model }) =>
      `--settings '${quote(hooksFile())}'${sessionId ? ` --resume ${sessionId}` : resume ? ' --resume' : ''}${withModel('--model', model)}`,
    fullAccess: '--dangerously-skip-permissions',
    // Codex and Antigravity open their own sign-in screen. Claude only prints "Not logged in" in small type.
    signedIn: 'auth status',
    signIn: 'auth login',
  },
  codex: {
    label: 'Codex CLI',
    commands: ['codex'],
    install: 'npm install -g @openai/codex',
    // Codex only notifies unfocused terminals by default. This app decides that itself.
    // "resume --last" goes on with the folder's newest session, for a pane that restarts with another model.
    args: ({ sessionId, resume, cont, model }) =>
      `${sessionId ? `resume ${sessionId} ` : cont ? 'resume --last ' : resume ? 'resume ' : ''}-c tui.notifications=true -c tui.notification_method=osc9 -c tui.notification_condition=always${withModel('-m', model)}`,
    fullAccess: '--dangerously-bypass-approvals-and-sandbox',
  },
  gemini: {
    label: 'Antigravity CLI (Gemini)',
    // Google moved free, Pro and Ultra accounts from `gemini` to `agy` on 18 June 2026.
    commands: ['agy', 'gemini'],
    install: 'winget install --exact --id Google.AntigravityCLI',
    // Antigravity has no flag for its session list, so the pane starts on its /resume command.
    // shortcut: agy 1.6.4 starts with these flags, but nothing past its first-run setup was run, because that consent is the user's. Check it once they have.
    // shortcut: -c and --model are agy's flags, the retired `gemini` command gets them too.
    // A session picked in the progress tree is opened by its id.
    args: ({ sessionId, resume, cont, model }) =>
      [sessionId ? `--conversation ${sessionId}` : cont ? '-c' : resume && "-i '/resume'", withModel('--model', model).trim()].filter(Boolean).join(' '),
    fullAccess: "$(if ($c.Name -like 'gemini*') { '--approval-mode=yolo' } else { '--dangerously-skip-permissions' })",
  },
};

const HIGH_WATER = 1_000_000;
const token = crypto.randomUUID();
const ptys = new Map();
let win;
let hookPort;
let quitting = false;

const quote = (s) => s.replaceAll("'", "''");
const withModel = (flag, model) => (model ? ` ${flag} '${quote(model)}'` : '');
const stateFile = () => path.join(app.getPath('userData'), 'state.json');
const hooksFile = () => path.join(app.getPath('userData'), 'claude-hooks.json');
const send = (channel, ...args) => win && !win.isDestroyed() && win.webContents.send(channel, ...args);

// Claude Code posts its own events here, so its status is reported and never guessed.
function startHookServer() {
  const server = http.createServer((req, res) => {
    if (req.method !== 'POST' || req.headers['x-cmux-token'] !== token) return res.writeHead(403).end();
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      res.writeHead(200).end();
      try {
        const e = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        send('hook', req.headers['x-cmux-pane'], {
          hook_event_name: e.hook_event_name,
          session_id: e.session_id,
          agent_id: e.agent_id,
          tool_name: e.tool_name,
          notification_type: e.notification_type,
          message: e.message,
          prompt: e.prompt?.slice(0, 200),
          last_assistant_message: e.last_assistant_message?.slice(0, 200),
        });
      } catch (err) {
        console.error('Bad hook payload', err.message);
      }
    });
  });
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      hookPort = server.address().port;
      const hook = {
        type: 'http',
        url: `http://127.0.0.1:${hookPort}/`,
        timeout: 5,
        headers: { 'X-Cmux-Token': '$CMUX_TOKEN', 'X-Cmux-Pane': '$CMUX_PANE' },
        allowedEnvVars: ['CMUX_TOKEN', 'CMUX_PANE'],
      };
      const events = ['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PermissionRequest', 'Notification', 'Stop', 'StopFailure'];
      const hooks = Object.fromEntries(events.map((e) => [e, [{ hooks: [hook] }]]));
      fs.writeFileSync(hooksFile(), JSON.stringify({ hooks }, null, 2));
      resolve();
    });
  });
}

// The agent is part of the shell's own command line. Typing it into a starting shell loses characters.
function agentScript(name, fullAccess, how) {
  const a = AGENTS[name];
  const find = `$c = Get-Command ${a.commands.join(',')} -CommandType Application,ExternalScript -ErrorAction SilentlyContinue | Select-Object -First 1`;
  const signIn = `& $c ${a.signedIn} *> $null`;
  const refreshPath = `$env:Path += ';' + [Environment]::GetEnvironmentVariable('Path','User') + ';' + [Environment]::GetEnvironmentVariable('Path','Machine')`;
  return [
    find,
    `if (!$c) { ${refreshPath}; ${find} }`,
    `if (!$c) { Write-Host '${a.label} is not installed.'; if ((Read-Host 'Run "${a.install}" now? (y/n)') -eq 'y') { ${a.install}; ${refreshPath}; ${find} } }`,
    // Panes that start together share one sign-in: the first runs it, the others wait and then check again.
    a.signIn &&
      `if ($c) { ${signIn}; if ($LASTEXITCODE) { $m = New-Object Threading.Mutex($false, 'cmux-win-sign-in'); try { while (!$m.WaitOne(500)) {} } catch {}; try { ${signIn}; if ($LASTEXITCODE) { & $c ${a.signIn} } } finally { $m.ReleaseMutex() } } }`,
    `if ($c) { & $c ${a.args(how)} ${fullAccess ? a.fullAccess : ''} }`,
    `Write-Host -NoNewline "$([char]27)]7770;exit$([char]7)"`,
  ]
    .filter(Boolean)
    .join('; ');
}

function spawnPane({ id, agent, sessionId, resume, cont, model, fullAccess, cwd, cols, rows }) {
  if (ptys.has(id)) return;
  if (agent && !AGENTS[agent]) throw new Error(`Unknown agent ${agent}`);
  if (sessionId && !/^[0-9a-f-]{36}$/i.test(sessionId)) sessionId = null;
  if (model && !/^[\w.:[\]-]{1,80}$/.test(model)) model = null; // It becomes part of a command line.
  if (agent && agent !== 'claude') {
    try {
      shareSkills({ home: os.homedir(), localAppData: process.env.LOCALAPPDATA });
    } catch (err) {
      // The agent still works without the shared skills, so say it in the pane and go on.
      send('pty:data', id, `Claude skills were not shared: ${err.message}\r\n`);
    }
  }
  const args = ['-NoLogo', '-NoExit'];
  if (agent) args.push('-Command', agentScript(agent, fullAccess === true, { sessionId, resume: resume === true, cont: cont === true, model }));
  const p = pty.spawn('powershell.exe', args, {
    name: 'xterm-256color',
    cols,
    rows,
    cwd: fs.existsSync(cwd) ? cwd : os.homedir(),
    env: { ...process.env, COLORTERM: 'truecolor', CMUX_PANE: id, CMUX_TOKEN: token },
  });
  const pane = { pty: p, buffer: '', timer: null, unread: 0 };
  ptys.set(id, pane);

  const flush = () => {
    pane.timer = null;
    pane.unread += pane.buffer.length;
    send('pty:data', id, pane.buffer);
    pane.buffer = '';
    if (pane.unread > HIGH_WATER) p.pause();
  };
  p.onData((data) => {
    if (pane.dead) return;
    pane.buffer += data;
    pane.timer ??= setTimeout(flush, 8);
  });
  p.onExit(() => {
    clearTimeout(pane.timer);
    if (pane.dead) return;
    if (pane.buffer) flush();
    ptys.delete(id);
    send('pty:exit', id);
  });
}

function killPane(id) {
  const pane = ptys.get(id);
  ptys.delete(id);
  if (pane) pane.dead = true; // A pane restarted under the same id must not get this one's last output.
  try {
    pane?.pty.kill();
  } catch {
    // The process has already exited.
  }
}

function openExternal(url) {
  if (/^https?:\/\//i.test(url)) shell.openExternal(url);
}

ipcMain.handle('init', () => {
  let state = null;
  try {
    state = JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') {
      // Keep an unreadable file for recovery. The next save would overwrite it.
      fs.renameSync(stateFile(), `${stateFile()}.bad`);
    }
  }
  return { state, build: Number(os.release().split('.')[2]), home: os.homedir() };
});
ipcMain.on('save', (_e, state) => {
  fs.writeFileSync(stateFile() + '.tmp', JSON.stringify(state, null, 2));
  fs.renameSync(stateFile() + '.tmp', stateFile());
});
ipcMain.handle('pick-folder', async (_e, title = 'Folder for the workspace') => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'], title });
  return r.filePaths[0];
});
ipcMain.handle('create-project', (_e, parent, name) => createProject(parent, name));
ipcMain.handle('project-dates', () => projectDates({ home: os.homedir(), localAppData: process.env.LOCALAPPDATA, appData: process.env.APPDATA }).catch(() => ({})));
ipcMain.handle('projects', () => {
  try {
    return knownProjects({ home: os.homedir(), localAppData: process.env.LOCALAPPDATA, appData: process.env.APPDATA });
  } catch {
    return []; // Claude's record cannot be read. "New workspace" then opens the folder dialog.
  }
});
// Every agent session on this computer with its steps, for the progress tree. Read from the first time the tree is shown,
// and sent again when an agent writes to its record.
ipcMain.handle('progress', () =>
  progress.watch({ home: os.homedir(), localAppData: process.env.LOCALAPPDATA }, (sessions) => send('progress', sessions)));
ipcMain.handle('branch', (_e, cwd) =>
  new Promise((resolve) => {
    execFile('git', ['-C', cwd, 'branch', '--show-current'], { windowsHide: true }, (err, out) =>
      resolve(err ? '' : out.trim())
    );
  })
);
// netstat is cheap, so PowerShell lists the processes only when a program began or stopped listening.
const PROCESS_SCAN = "Get-CimInstance Win32_Process | ForEach-Object { '' + $_.ProcessId + ' ' + $_.ParentProcessId }";
const run = (file, args) =>
  new Promise((resolve) => execFile(file, args, { windowsHide: true, timeout: 12000, maxBuffer: 1 << 24 }, (err, out) => resolve(err ? '' : out)));
let scanned = {}; // {key, out}: the listeners at the last scan, and its answer
// groups holds the pane ids of each workspace. The answer holds each workspace's ports.
ipcMain.handle('ports', async (_e, groups) => {
  // A listening socket has port 0 at its other end. The word for the state depends on the Windows language.
  const listeners = [...(await run('netstat.exe', ['-ano'])).matchAll(/^\s*TCP\s+\S+:(\d+)\s+\S+:0\s.*?(\d+)\s*$/gm)].map((l) => [Number(l[1]), Number(l[2])]);
  const key = listeners.join(' ');
  if (scanned.key !== key) scanned = { key, out: run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', PROCESS_SCAN]) };
  const out = await scanned.out;
  if (!out) scanned = {}; // The scan failed. The next round tries again.
  const procs = out.split(/\r?\n/).map((line) => line.split(' ').map(Number));
  return groups.map((ids) => Lib.ports(ids.map((id) => ptys.get(id)?.pty.pid).filter(Boolean), procs, listeners));
});
// The GitHub CLI finds the pull request of the folder's branch. Asked once a minute per branch.
const prs = new Map(); // cwd -> {branch, at, pr}
ipcMain.handle('pr', (_e, cwd, branch) => {
  const known = prs.get(cwd);
  if (known?.branch === branch && Date.now() - known.at < 60000) return known.pr;
  return new Promise((resolve) => {
    // The shell lets Windows find gh.exe and also a gh.cmd. The command line is fixed text.
    execFile('gh pr view --json number,state,url', { cwd, shell: true, windowsHide: true, timeout: 12000 }, (err, out) => {
      let pr = null;
      try {
        const { number, state, url } = JSON.parse(err ? 'null' : out);
        if (Number.isInteger(number) && /^https:\/\//.test(url)) pr = { number, state: String(state).toLowerCase(), url };
      } catch {
        // No pull request, no GitHub CLI, or not signed in: the sidebar shows none.
      }
      prs.set(cwd, { branch, at: Date.now(), pr });
      resolve(pr);
    });
  });
});
ipcMain.handle('skills', () => listSkills({ home: os.homedir(), localAppData: process.env.LOCALAPPDATA }));
// A hidden test window must not open voice typing over whatever the user is doing.
ipcMain.handle('voice', () => (process.env.CMUX_HIDDEN ? false : startDictation().then(() => true)));
// True when the Speak box can listen by itself. A hidden test window gets a microphone only if it is a stand-in one.
const speechStatus = (status) => win?.webContents.send('speech:status', status);
ipcMain.handle('speech', () => {
  const own = speech.installed() && (!process.env.CMUX_HIDDEN || app.commandLine.hasSwitch('use-fake-device-for-media-stream'));
  if (own) speech.warm(speechStatus); // The models load while the first words are said.
  return own;
});
ipcMain.handle('speech:transcribe', (_e, samples, draft) => speech.transcribe(samples, speechStatus, draft === true));
ipcMain.handle('models:list', (_e, cwd) => models.listModels(cwd));
// Each model as {id, name}, with preferred on the one a pane without a choice starts on.
ipcMain.handle('agent-models', async (_e, agent) => {
  const list = await agentModels(agent, os.homedir());
  const usual = defaultModel(agent, list);
  return list.map((m) => ({ ...m, preferred: m === usual }));
});
// Antigravity's list comes from its own program, so a pane waits at most 6 seconds for it and then starts on Antigravity's own default.
const usualModel = async (agent) =>
  defaultModel(agent, await Promise.race([agentModels(agent, os.homedir()), new Promise((r) => setTimeout(r, 6000, []))]))?.id;
ipcMain.handle('usage', usage);
ipcMain.handle('models:read', (_e, file) => models.readModel(file));
ipcMain.handle('models:changed', (_e, file) => models.changedAt(file));
ipcMain.handle('pty:spawn', async (_e, opts) => spawnPane({ ...opts, model: opts.model || (opts.agent ? await usualModel(opts.agent) : undefined) }));
ipcMain.on('pty:write', (_e, id, data) => ptys.get(id)?.pty.write(data));
ipcMain.on('pty:resize', (_e, id, cols, rows) => ptys.get(id)?.pty.resize(cols, rows));
ipcMain.on('pty:kill', (_e, id) => killPane(id));
ipcMain.on('pty:ack', (_e, id, n) => {
  const pane = ptys.get(id);
  if (!pane) return;
  const wasFull = pane.unread > HIGH_WATER;
  pane.unread -= n;
  if (wasFull && pane.unread <= HIGH_WATER) pane.pty.resume();
});
ipcMain.on('copy', (_e, text) => clipboard.writeText(text.replace(/\r?\n/g, '\r\n')));
ipcMain.handle('paste', async () => ({ text: await clipboard.readText(), image: await clipboard.has('image/png') }));
ipcMain.on('open-external', (_e, url) => openExternal(url));
ipcMain.on('notify', (_e, id, title, body) => {
  win.flashFrame(true);
  if (process.env.CMUX_HIDDEN) return;
  const n = new Notification({ title, body });
  n.on('click', () => {
    if (win.isMinimized()) win.restore();
    win.focus();
    send('focus-pane', id);
  });
  n.show();
});

function createWindow() {
  win = new BrowserWindow({
    width: 1400,
    height: 860,
    show: !process.env.CMUX_HIDDEN, // The tests must not take the keyboard from the user.
    minWidth: 640,
    minHeight: 400,
    title: 'cmux for Windows',
    icon,
    backgroundColor: '#0e1217',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), sandbox: true, webviewTag: true },
  });
  // The microphone is for this window's Speak box, and for sound only. A page in a browser pane gets neither microphone nor camera.
  session.defaultSession.setPermissionRequestHandler((contents, permission, done, details) =>
    done(permission !== 'media' || (contents === win.webContents && details.mediaTypes?.join() === 'audio')));
  win.loadFile('index.html');
  win.on('focus', () => win.flashFrame(false));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(({ url }) => {
    openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-attach-webview', (_e, prefs) => {
    delete prefs.preload;
    prefs.nodeIntegration = false;
    prefs.contextIsolation = true;
    prefs.sandbox = true;
  });
  win.webContents.on('did-attach-webview', (_e, guest) => {
    guest.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) guest.loadURL(url);
      return { action: 'deny' };
    });
  });
  win.on('close', async (e) => {
    if (quitting) return;
    e.preventDefault();
    const busy = await win.webContents.executeJavaScript('busyCount()').catch(() => 0);
    if (busy) {
      const { response } = await dialog.showMessageBox(win, {
        type: 'warning',
        message: `${busy} agent${busy > 1 ? 's are' : ' is'} still working.`,
        detail: 'Closing the window stops them.',
        buttons: ['Close and stop them', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
      });
      if (response === 1) return;
    }
    quitting = true;
    quit();
  });
}

// Stops every pane first. node-pty needs a moment to end the process tree of each one,
// and an app that quits with a pane still running can crash or hang on its way out.
function quit() {
  const wait = ptys.size ? 600 : 0;
  for (const id of [...ptys.keys()]) killPane(id);
  speech.stop();
  setTimeout(() => app.quit(), wait);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.setAppUserModelId(APP_ID);
  Menu.setApplicationMenu(null); // Its Ctrl+R and Ctrl+W would reload or close the window.
  app.on('second-instance', () => {
    if (win.isMinimized()) win.restore();
    win.focus();
  });
  app.on('window-all-closed', quit);
  app
    .whenReady()
    .then(startHookServer)
    .then(createWindow)
    .then(addToStartMenu);
}
