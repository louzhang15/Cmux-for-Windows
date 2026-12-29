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
const copies = require('./copies');
const { ask } = require('./ask');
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
    args: ({ sessionId, resume, model, goOn }) =>
      `--settings '${quote(hooksFile())}'${sessionId ? ` --resume ${sessionId}` : resume ? ' --resume' : ''}${withModel('--model', model)}${goOn}`,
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
    args: ({ sessionId, resume, cont, model, goOn }) =>
      `${sessionId ? `resume ${sessionId} ` : cont ? 'resume --last ' : resume ? 'resume ' : ''}-c tui.notifications=true -c tui.notification_method=osc9 -c tui.notification_condition=always${withModel('-m', model)}${goOn}`,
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
    args: ({ sessionId, resume, cont, model, goOn }) =>
      [sessionId ? `--conversation ${sessionId}${goOn && ` -i${goOn}`}` : cont ? '-c' : resume && "-i '/resume'", withModel('--model', model).trim()].filter(Boolean).join(' '),
    fullAccess: "$(if ($c.Name -like 'gemini*') { '--approval-mode=yolo' } else { '--dangerously-skip-permissions' })",
  },
};

const HIGH_WATER = 1_000_000;
const token = crypto.randomUUID();
const ptys = new Map();
const alive = new Set(); // every pty whose program has not ended yet, also of panes that were closed or started again
let win;
let hookPort;
let quitting = false;

const quote = (s) => s.replaceAll("'", "''");
const withModel = (flag, model) => (model ? ` ${flag} '${quote(model)}'` : '');
const stateFile = () => path.join(app.getPath('userData'), 'state.json');
const hooksFile = () => path.join(app.getPath('userData'), 'claude-hooks.json');
// Nothing more once the app quits: what an agent reports while it is stopped must not pass for the end of its work.
const send = (channel, ...args) => !quitting && win && !win.isDestroyed() && win.webContents.send(channel, ...args);

// Claude Code posts its own events here, so its status is reported and never guessed.
function startHookServer() {
  const server = http.createServer((req, res) => {
    if (req.method !== 'POST' || req.headers['x-cmux-token'] !== token) return res.writeHead(403).end();
    // An agent asks for a restart of this app. It is at work itself, so it gets its answer at once and the window waits for it.
    if (req.url === '/restart') {
      send('restart', req.headers['x-cmux-pane']);
      return res.writeHead(202, { 'Content-Type': 'text/plain' }).end(`${Lib.NOTES.wrapUp}\n`);
    }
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
          made: models.madeWork(e),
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
  // A new Windows PC runs no scripts, so there the .cmd of an agent is taken in place of its .ps1.
  const kinds = `$k = if ((Get-ExecutionPolicy) -in 'Restricted','AllSigned') { 'Application' } else { 'Application','ExternalScript' }`;
  const find = `$c = Get-Command ${a.commands.join(',')} -CommandType $k -ErrorAction SilentlyContinue | Select-Object -First 1`;
  const signIn = `& $c ${a.signedIn} *> $null`;
  const refreshPath = `$env:Path += ';' + [Environment]::GetEnvironmentVariable('Path','User') + ';' + [Environment]::GetEnvironmentVariable('Path','Machine')`;
  const steps = [
    kinds,
    find,
    `if (!$c) { ${refreshPath}; ${find} }`,
    `if (!$c) { Write-Host '${a.label} is not installed.'; if ((Read-Host 'Run "${a.install}" now? (y/n)') -eq 'y') { ${a.install.replace(/^npm /, 'npm.cmd ')}; ${refreshPath}; ${find} } }`,
    // Panes that start together share one sign-in: the first runs it, the others wait and then check again.
    a.signIn &&
      `if ($c) { ${signIn}; if ($LASTEXITCODE) { $m = New-Object Threading.Mutex($false, 'cmux-win-sign-in'); try { if (!$m.WaitOne(500)) { Write-Host 'Waiting for the sign-in in another pane.'; while (!$m.WaitOne(500)) {} } } catch {}; try { ${signIn}; if ($LASTEXITCODE) { & $c ${a.signIn} } } finally { $m.ReleaseMutex() } } }`,
    `if ($c) { & $c ${a.args(how)} ${fullAccess ? a.fullAccess : ''} }`,
  ];
  // The last line says that the agent has ended, also after Ctrl+C in one of the steps.
  return `try { ${steps.filter(Boolean).join('; ')} } finally { [Console]::Write("$([char]27)]7770;exit$([char]7)") }`;
}

// Claude deletes the record of a session after some weeks. Asked for one that is gone, it would only print an error.
function hasClaudeSession(id) {
  const stored = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');
  try {
    return fs.readdirSync(stored).some((dir) => fs.existsSync(path.join(stored, dir, `${id}.jsonl`)));
  } catch {
    return true; // The records cannot be read, so Claude decides.
  }
}

function spawnPane({ id, agent, sessionId, resume, cont, model, goOn, fullAccess, cwd, cols, rows }) {
  if (ptys.has(id)) return;
  if (agent && !AGENTS[agent]) throw new Error(`Unknown agent ${agent}`);
  if (sessionId && !/^[0-9a-f-]{36}$/i.test(sessionId)) sessionId = null;
  if (model && !/^[\w.:[\]-]{1,80}$/.test(model)) model = null; // It becomes part of a command line.
  // Never in another folder instead: an agent would then change files that nobody meant.
  if (!fs.statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`The folder ${cwd} is gone. It may be renamed, deleted, or on a drive that is not connected.`);
  if (agent === 'claude' && sessionId && !hasClaudeSession(sessionId)) {
    sessionId = null;
    send('pty:data', id, 'The earlier session of this pane is no longer on this computer, so Claude starts a new one.\r\n');
  }
  if (agent && agent !== 'claude') {
    try {
      shareSkills({ home: os.homedir(), localAppData: process.env.LOCALAPPDATA });
    } catch (err) {
      // The agent still works without the shared skills, so say it in the pane and go on.
      send('pty:data', id, `Claude skills were not shared: ${err.message}\r\n`);
    }
  }
  // PowerShell opens a folder with [ or ] in its name somewhere else, and a profile can change the folder. So the first command goes there.
  const there = `Set-Location -LiteralPath '${quote(cwd)}'`;
  const script = agent ? `${there}; ${agentScript(agent, fullAccess === true, { sessionId, resume: resume === true, cont: cont === true, model, goOn: sessionId && goOn === true ? ` '${Lib.NOTES.goOn}'` : '' })}` : there;
  const args = ['-NoLogo', '-NoExit', '-Command', script];
  const p = pty.spawn('powershell.exe', args, {
    name: 'xterm-256color',
    cols,
    rows,
    cwd,
    env: { ...process.env, COLORTERM: 'truecolor', CMUX_PANE: id, CMUX_TOKEN: token, CMUX_RESTART_URL: `http://127.0.0.1:${hookPort}/restart` },
  });
  const pane = { pty: p, buffer: '', timer: null, unread: 0 };
  ptys.set(id, pane);
  alive.add(p);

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
    alive.delete(p);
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
  let lost;
  try {
    state = JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') {
      // Keep an unreadable file for recovery. The next save would overwrite it.
      lost = `${stateFile()}.${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}.bad`;
      fs.renameSync(stateFile(), lost);
    }
  }
  return { state, lost, build: Number(os.release().split('.')[2]), home: os.homedir(), screenReader: app.accessibilitySupportEnabled };
});
// Another program, such as a virus scanner, can hold the file for a moment. After five tries the user is told.
let saving;
function saveState(state, tries = 5) {
  clearTimeout(saving);
  try {
    fs.writeFileSync(stateFile() + '.tmp', JSON.stringify(state, null, 2));
    fs.renameSync(stateFile() + '.tmp', stateFile());
  } catch (err) {
    if (tries > 1) saving = setTimeout(saveState, 1000, state, tries - 1);
    else dialog.showMessageBox(win, { type: 'warning', message: 'The open projects and terminals could not be saved.', detail: err.message });
  }
}
let frozen = 0; // no saving before this time
ipcMain.on('save', (_e, state) => Date.now() < frozen || saveState(state));
// The window has saved who goes on afterwards. The new app starts with the same arguments, once this one has ended.
ipcMain.on('restart', () => {
  frozen = Infinity;
  quitting = true;
  app.relaunch();
  quit();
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
// The copies of a project that agents work in, each a git worktree on a branch of its own.
ipcMain.handle('copies', (_e, cwd) => copies.projectCopies(cwd, os.homedir()));
ipcMain.handle('copies:uncommitted', (_e, cwd) => copies.uncommitted(cwd));
ipcMain.handle('copies:add', (_e, cwd, name) => copies.addCopy(cwd, String(name), os.homedir()));
ipcMain.handle('copies:merge', (_e, cwd, dir) => copies.mergeCopy(cwd, dir, os.homedir()));
ipcMain.handle('copies:remove', async (_e, cwd, dir, force) => {
  await copies.removeCopy(cwd, dir, force === true, os.homedir());
  const left = progress.forget(dir);
  if (left) send('progress', left);
});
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
    ask('gh pr view --json number,state,url', 12000, { cwd }, (err, out) => {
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
ipcMain.handle('works', (_e, cwd, made, pick) => models.listWorks(cwd, made, pick));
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
// Finding the usual model takes time. A pane that was closed or started again meanwhile must not start this one's agent.
const starts = new Map(); // pane id -> its newest start
ipcMain.handle('pty:spawn', async (_e, opts) => {
  starts.set(opts.id, opts);
  const model = opts.model || (opts.agent ? await usualModel(opts.agent) : undefined);
  if (quitting || starts.get(opts.id) !== opts) return; // A pane that starts after quit() has stopped the others would keep the app from ending.
  starts.delete(opts.id);
  spawnPane({ ...opts, model });
});
ipcMain.on('pty:write', (_e, id, data) => ptys.get(id)?.pty.write(data));
ipcMain.on('pty:resize', (_e, id, cols, rows) => {
  try {
    ptys.get(id)?.pty.resize(cols, rows);
  } catch {
    // The process has just exited.
  }
});
ipcMain.on('pty:kill', (_e, id) => {
  starts.delete(id);
  killPane(id);
});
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
  // The microphone is for this window's Speak box, and for sound only. A page in a browser pane may fill the pane, and gets nothing else:
  // no camera, clipboard, location, notifications or other programs.
  const mayPage = (permission) => permission === 'fullscreen';
  session.defaultSession.setPermissionRequestHandler((contents, permission, done, details) =>
    done(contents === win.webContents ? permission !== 'media' || details.mediaTypes?.join() === 'audio' : mayPage(permission)));
  session.defaultSession.setPermissionCheckHandler((contents, permission) => contents === win.webContents || mayPage(permission));
  // Electron lets a page that is a file read every other file on this computer. A page that an agent wrote gets what a normal browser gives it: its own pictures, styles and scripts.
  const parts = ['mainFrame', 'stylesheet', 'script', 'image', 'font', 'media'];
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['file://*'] }, ({ webContents, resourceType }, answer) =>
    answer({ cancel: webContents !== win.webContents && !parts.includes(resourceType) }));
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
  // Esc leaves the whole screen, also while a page or a 3D model in it has the keyboard.
  const escape = (_e, input) => input.type === 'keyDown' && input.key === 'Escape' && send('escape');
  win.webContents.on('before-input-event', escape);
  win.webContents.on('did-attach-webview', (_e, guest) => {
    guest.on('before-input-event', escape);
    guest.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) guest.loadURL(url);
      return { action: 'deny' };
    });
  });
  // Windows shuts down and may stop the agents before this window. What was saved until now says who was working. A shutdown that is cancelled lets saving go on.
  win.on('query-session-end', () => (frozen = Date.now() + 30000));
  win.on('close', async (e) => {
    if (quitting) return;
    e.preventDefault();
    const busy = await win.webContents.executeJavaScript('busyCount()').catch(() => 0);
    if (busy) {
      const { response } = await dialog.showMessageBox(win, {
        type: 'warning',
        message: `${busy} agent${busy > 1 ? 's are' : ' is'} still working.`,
        detail: 'Closing the window stops them. When you open it again, each one comes back with its conversation and asks whether to continue.',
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

// Stops every pane first, and waits until each has ended, for at most 8 seconds.
// An app that quits with a pane still running can crash or hang on its way out.
function quit() {
  for (const id of [...ptys.keys()]) killPane(id);
  speech.stop();
  const end = Date.now() + 8000;
  const wait = setInterval(() => {
    if (alive.size && Date.now() < end) return;
    clearInterval(wait);
    app.quit();
  }, 50);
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
