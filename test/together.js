// End to end check of several agents on one project: their copies, the list of tasks, and what must not go wrong around them.
const assert = require('node:assert');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { start, until, sleep } = require('./driver');

(async () => {
  const data = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cmux-win-test-')));
  const [home, fakes, user, shop, odd] = ['home', 'fakes', 'user', 'web shop', 'app [1]'].map((name) => path.join(data, name));
  for (const dir of [path.join(home, 'AppData', 'Local'), fakes, user, shop, odd]) fs.mkdirSync(dir, { recursive: true });
  const pathKey = Object.keys(process.env).find((k) => k.toLowerCase() === 'path');
  const env = { ...process.env, [pathKey]: `${fakes};${process.env[pathKey]}`, USERPROFILE: home, HOME: home, LOCALAPPDATA: path.join(home, 'AppData', 'Local'), APPDATA: path.join(data, 'roaming'), CMUX_SPEECH: 'fake' };
  const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const write = (dir, file, text) => fs.writeFileSync(path.join(dir, file), text);
  const read = (dir, file) => fs.readFileSync(path.join(dir, file), 'utf8').replaceAll('\r', '');
  write(home, '.gitconfig', '[user]\n name = Test\n email = test@example.com\n');
  git(shop, 'init', '-q', '-b', 'main');
  write(shop, 'index.html', '<h1>Shop</h1>\n');
  write(shop, 'server.js', 'listen(3000)\n');
  git(shop, 'add', '-A');
  git(shop, 'commit', '-qm', 'first');
  write(home, '.claude.json', JSON.stringify({ projects: { [shop]: {} } }));
  // Stand-ins that stay open and write down where they run. Antigravity takes 3 seconds to list its models.
  const runs = path.join(data, 'runs.txt');
  fs.writeFileSync(runs, '');
  write(fakes, 'agent.js', `require('fs').appendFileSync(${JSON.stringify(runs)}, process.argv[2] + '|' + process.cwd() + '|' + process.argv.slice(3).join(' ') + '\\n');
require('fs').writeFileSync(${JSON.stringify(path.join(data, 'address.json'))}, JSON.stringify([process.env.CMUX_RESTART_URL, process.env.CMUX_TOKEN]));
process.stdin.setRawMode?.(true);
process.stdout.write('READY ' + process.argv[2] + '\\r\\n> ');
process.stdin.on('data', (b) => (b[0] === 3 ? process.exit() : 0, process.stdout.write(b.toString().replace(/\\r/g, '\\r\\nSENT\\r\\n> '))));`);
  const quiet = '@if "%~1"=="-p" exit /b 1\r\n@if "%~1"=="app-server" exit /b 1\r\n@if "%~1"=="usage" exit /b 1\r\n@if "%~1 %~2"=="auth status" exit /b 0\r\n';
  for (const name of ['claude', 'codex', 'agy']) {
    write(fakes, `${name}.cmd`, `${quiet}${name === 'agy' ? '@if "%~1"=="models" (ping -n 4 127.0.0.1 >nul & exit /b 1)\r\n' : ''}@node "%~dp0agent.js" ${name} %*\r\n`);
  }
  write(fakes, 'gh.cmd', '@exit /b 1\r\n');
  // A repository that brings its own gh.cmd must not get to run it.
  write(shop, 'gh.cmd', `@echo x>"${path.join(data, 'planted')}"\r\n`);
  git(shop, 'add', '-A');
  git(shop, 'commit', '-qm', 'second');
  const gone = path.join(data, 'gone');
  write(user, 'state.json', JSON.stringify({ active: 0, solo: true, workspaces: [
    { name: 'web shop', cwd: shop, tree: { id: 'a1', kind: 'claude' }, focus: 'a1' },
    { name: 'app [1]', cwd: odd, tree: { id: 'o1', kind: 'codex' }, focus: 'o1' },
    { name: 'gone', cwd: gone, tree: { id: 'g1', kind: 'claude' }, focus: 'g1' },
  ] }));

  let app = await start(user, env);
  const started = () => fs.readFileSync(runs, 'utf8').split('\n').filter(Boolean).map((line) => line.split('|'));
  const inPane = (text) => until(async () => (await app.screen()).includes(text), text, 30000);
  const text = (selector) => app.run(`document.querySelector(${JSON.stringify(selector)})?.textContent || ''`);
  // Pictures for a person to look at. A hidden window sometimes draws no frame, so none is waited for longer than 5 seconds.
  const shot = async (name) => process.env.CMUX_SHOTS && Promise.race([app.shot(path.join(process.env.CMUX_SHOTS, `${name}.png`)), sleep(5000)]);
  try {
    await app.run('window.asked = []; window.answer = true; window.confirm = (words) => (asked.push(words), answer)');
    await inPane('READY claude');
    if (process.env.CMUX_SHOTS) await app.cdp('Emulation.setDeviceMetricsOverride', { width: 1400, height: 860, deviceScaleFactor: 2, mobile: false });

    // ---- a second agent on the same project gets a copy of its own ----
    await until(() => app.run('active.copies?.ready'), 'the state of the project');
    write(shop, 'notes.txt', 'mine\n'); // not committed, so the copy starts without it
    await app.run('document.querySelector(".ws-add").click()');
    await until(() => app.run('!!focusedView().el.querySelector(".where-to")'), 'the question where it works');
    assert.equal(await app.run('focusedView().el.querySelector(".where-to :checked").value'), 'new');
    await until(async () => /does not have the one file/.test(await text('.where-to')), 'the note about work that is not committed');
    await shot('choose');
    await app.run('focusedView().el.querySelector(".where-to [type=text]").focus()');
    for (const c of 'Front end 2') await app.key(c, 0, c.toUpperCase().charCodeAt(0)); // The 2 belongs to the name. It must not start Codex.
    await app.type('Front end 2');
    assert.equal(await app.run('focusedView().pane.kind'), 'choose');
    await app.run('focusedView().el.querySelector(".where-to [type=text]").value = "Front end 2"');
    await app.run('[...focusedView().el.querySelectorAll(".start")][1].click()');
    await inPane('READY codex');
    const copy = await app.run('focusedView().pane.cwd');
    assert.equal(copy, path.join(home, '.cmux-win', 'worktrees', path.basename(path.dirname(copy)), 'front-end-2'));
    assert.deepEqual(started().map(([who, where]) => `${who} ${where}`), [`claude ${shop}`, `codex ${copy}`]);
    assert.equal(await app.run('focusedView().el.querySelector(".where").textContent'), 'front-end-2');
    console.log('ok a second agent on one project gets its own copy, under the name it was given');

    // ---- the list of tasks ----
    write(copy, 'index.html', '<h1>Bright shop</h1>\n');
    write(copy, 'style.css', 'h1 { color: tomato }\n');
    const front = await app.run('active.focus');
    await app.run(`setStatus(views.get("a1"), { state: "working", message: "Add a cart to the server" }); setStatus(views.get("${front}"), { state: "needs", message: "Approval requested" }); views.get("${front}").since -= 4 * 60000`);
    assert.equal(await app.run('document.getElementById("tree-button").getAttribute("aria-label")'), 'Tasks, 1 needs you, 1 working');
    await app.run('toggleTree()');
    await app.run('refreshWorkspaces()');
    await until(async () => /2 changed files to add/.test(await text('#tree-list')), 'the branches');
    const cells = (selector) => app.run(`[...document.querySelectorAll(${JSON.stringify(selector)})].map((r) => [...r.children].map((c) => c.textContent).filter(Boolean).join("|"))`);
    assert.deepEqual(await cells('#now .row'), ['Codex session|for 4 min|Codex in web shop, front-end-2|Needs you|2 changed files', 'Add a cart to the server|now|Claude in web shop|Working']);
    assert.deepEqual(await cells('.branch'), ['main|project folder', 'front-end-2|2 changed files to add']);
    assert.deepEqual(await cells('.branches .session .row'), ['Add a cart to the server|now|Working', 'Codex session|for 4 min|Needs you']);
    await shot('tasks');
    await app.run('focusPane("a1"); document.querySelector("#now .row").click()');
    assert.equal(await app.run('active.focus'), front, 'a click on a task goes to its terminal');
    console.log('ok the tasks show who works on what, for how long, and on which branch');

    // ---- the work of a copy goes into the project ----
    const panel = '#copy';
    const press = (label) => app.run(`[...document.querySelectorAll("#copy button")].find((b) => b.textContent === ${JSON.stringify(label)}).click()`);
    const says = (words) => until(async () => (await text(panel)).includes(words) && (await app.run('!document.querySelector("#copy .create")?.disabled || /Everything in it/.test(document.getElementById("copy").textContent)')), words);
    await app.run('focusedView().el.querySelector(".where").click()');
    await says('style.css');
    await shot('copy');
    await press('Add to main');
    await says('Added to main');
    assert.deepEqual([read(shop, 'index.html'), read(shop, 'style.css'), read(shop, 'notes.txt')], ['<h1>Bright shop</h1>\n', 'h1 { color: tomato }\n', 'mine\n']);
    await app.run('document.getElementById("copy").close()');
    // Both sides change the same line. The project folder's change is not committed at first.
    write(copy, 'index.html', '<h1>Red shop</h1>\n');
    write(shop, 'index.html', '<h1>Blue shop</h1>\n');
    await app.run(`showCopy(active, ${JSON.stringify(copy)})`);
    await says('index.html');
    await press('Add to main');
    await says('not committed yet: index.html');
    git(shop, 'commit', '-qam', 'blue');
    await press('Add to main');
    await says('both changed the same places in: index.html');
    assert.equal(read(shop, 'index.html'), '<h1>Blue shop</h1>\n');
    await shot('conflict');
    await press('Let Codex join them');
    await inPane('SENT');
    assert.match((await app.screen()).replace(/\s+/g, ' '), /Merge the branch main into this branch/);
    console.log('ok the work of a copy is added to the project, and a conflict goes to its agent with nothing changed');

    // ---- the start screen offers the copy once its agent is gone, and it can be deleted ----
    await app.run('asked.length = 0; answer = false');
    await app.run(`setStatus(views.get("${front}"), { state: "needs", message: "Approval requested" }); closePane("${front}")`);
    assert.equal(await app.run('views.has(active.focus) + " " + asked.join()'), 'true Codex (front-end-2) is waiting for you. Stop it?', 'an agent that waits for an answer is not stopped unasked');
    await app.run(`answer = true; closePane("${front}")`);
    assert.equal(fs.existsSync(copy), true, 'a copy with work stays when its terminal is closed');
    await app.run('addAgent(active)');
    await until(async () => /In the copy front-end-2/.test(await text('.where-to')), 'the copy as a choice');
    await app.run('closePane(active.focus)');
    await app.run(`showCopy(active, ${JSON.stringify(copy)})`);
    await says('index.html');
    await app.run('asked.length = 0');
    await press('Delete the copy');
    await until(() => !fs.existsSync(copy), 'the copy deleted');
    assert.match(await app.run('asked.join()'), /Delete front-end-2 for good\? 1 changed file in it will be lost/);
    await until(() => git(shop, 'branch', '--format=%(refname:short)') === 'main', 'its branch deleted');
    // A copy whose agent never got a prompt goes with its pane.
    await until(() => app.run('active.copies.copies.length === 0'), 'no copies left');
    await app.run('addAgent(active)');
    await app.run('[...focusedView().el.querySelectorAll(".start")][0].click()');
    await inPane('READY claude');
    const unused = await app.run('focusedView().pane.cwd');
    assert.equal(path.basename(unused), 'claude');
    assert.equal(await app.run('focusedView().el.querySelector(".title").textContent'), 'Claude 2');
    await app.run('closePane(active.focus)');
    await until(() => !fs.existsSync(unused), 'the unused copy deleted', 30000);
    console.log('ok a copy with work stays until it is deleted, and an unused one goes with its terminal');

    // ---- two Codex panes in one folder keep their conversations apart ----
    const addCodex = async () => {
      await app.run('addAgent(active)');
      await app.run('focusedView().el.querySelector(".where-to [value=folder]").click(); [...focusedView().el.querySelectorAll(".start")][1].click()');
      await inPane('READY codex');
      return app.run('active.focus');
    };
    const [one, two] = [await addCodex(), await addCodex()];
    const session = 'cccccccc-1111-4222-8333-444444444444';
    await app.run('readProgress()');
    await app.run(`views.get("${two}").term.input("\\r", true); showProgress([{ agent: "codex", id: "${session}", cwd: ${JSON.stringify(shop)}, title: "Fix the server", started: Date.now(), time: Date.now(), state: "working", steps: [] }])`);
    assert.equal(await app.run(`views.get("${one}").pane.sessionId + " " + views.get("${two}").pane.sessionId`), `undefined ${session}`);
    await app.run(`views.get("${one}").pane.used = true; restart(views.get("${one}"), true); restart(views.get("${two}"), true)`);
    await until(() => started().filter(([who]) => who === 'codex').length >= 5, 'both Codex panes again', 30000);
    const again = started().filter(([who]) => who === 'codex').slice(-2).map(([, , args]) => args.split(' -c ')[0]).sort();
    assert.deepEqual(again, [`resume ${session}`, 'resume'].sort());
    await app.run(`closePane("${one}"); closePane("${two}")`);
    console.log('ok two Codex panes in one folder keep their own conversations');

    // ---- what the check of the whole app found ----
    // A Gemini pane that is closed while it waits for the list of models starts nothing.
    await app.run('addAgent(active)');
    await app.run('focusedView().el.querySelector(".where-to [value=folder]").click(); [...focusedView().el.querySelectorAll(".start")][2].click()');
    await sleep(500);
    await app.run('closePane(active.focus)');
    // A held key closes one pane. Keys behind a panel close none.
    await app.run('addAgent(active)');
    await app.run('splitPane(active.focus, "col")');
    const panes = () => app.run('Lib.leaves(active.tree).length');
    assert.equal(await panes(), 3);
    await app.run('document.getElementById("help").showModal()');
    const w = (repeat) => app.run(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "W", code: "KeyW", ctrlKey: true, shiftKey: true, repeat: ${repeat}, bubbles: true }))`);
    await w(false);
    assert.equal(await panes(), 3);
    await app.run('document.getElementById("help").close()');
    for (const repeat of [false, true, true]) await w(repeat);
    assert.equal(await panes(), 2);
    await app.run('closePane(active.focus)');
    // Escape on a question of Claude ends the waiting. The same state again leaves the sidebar's buttons where they are.
    await app.run('setStatus(views.get("a1"), { state: "needs", message: "May I?" }); views.get("a1").term.input("\\x1b", true)');
    assert.equal(await app.run('views.get("a1").state'), null);
    assert.equal(await app.run('(() => { const say = () => setStatus(views.get("a1"), { state: "working", message: "Go" }); say(); const b = document.querySelector(".ws"); say(); return b === document.querySelector(".ws"); })()'), true);
    await app.run('setStatus(views.get("a1"), { state: null, message: "" })');
    // F6 leaves the terminal for the sidebar, the tasks and back.
    const where = () => app.run('document.activeElement.closest("#sidebar, #tree, #stage")?.id');
    await app.run('focusPane("a1")');
    const round = [];
    for (let i = 0; i < 3; i++) {
      await app.key('F6', 0, 117);
      round.push(await where());
    }
    assert.deepEqual(round, ['sidebar', 'tree', 'stage']);
    // On a Russian keyboard the same keys work.
    await app.run('document.dispatchEvent(new KeyboardEvent("keydown", { key: "В", code: "KeyD", ctrlKey: true, shiftKey: true, bubbles: true }))');
    assert.equal(await panes(), 2);
    await app.run('closePane(active.focus)');

    // A digit on the start screen starts that agent, and is not typed into it.
    await app.run('addAgent(active); focusedView().el.querySelector(".where-to [value=folder]").click(); focusedView().el.querySelector(".start").focus()');
    await app.cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: '1', code: 'Digit1', text: '1' });
    await app.cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: '1', code: 'Digit1' });
    await inPane('READY claude');
    assert.doesNotMatch((await app.screen()).split('READY claude')[1], /1/);
    // An agent that ends says so, and a click starts it again.
    const ended = await app.run('active.focus');
    const runsBefore = started().length;
    await app.run(`cmux.write("${ended}", "\\x03")`);
    await until(async () => (await text('.ended span')) === 'Claude 2 has ended. This is a plain terminal now.', 'the line of an ended agent', 30000);
    await app.run('document.querySelector(".ended button").click()');
    await until(() => started().length > runsBefore, 'the agent started again', 30000);
    assert.equal(await app.run('document.querySelectorAll(".ended").length'), 0);
    // Two agents in one folder: each terminal has its own pane for what its agent makes, and a change is asked for in that pane.
    const viewer = (of) => `views.get(Lib.leaves(active.tree).find((p) => p.of === "${of}")?.id)`;
    const inViewer = (of, code) => app.run(`((v) => ${code})(${viewer(of)})`);
    for (const [of, name] of [['a1', 'first'], [ended, 'second']]) {
      write(shop, `${name}.html`, `<h1>${name}</h1>`);
      await app.run(`views.get("${of}").pane.made = [{ file: ${JSON.stringify(path.join(shop, `${name}.html`))}, at: 1 }]; views.get("${of}").el.querySelector(".cad").click()`);
    }
    for (const [of, name] of [['a1', 'first'], [ended, 'second']]) {
      await until(() => inViewer(of, `v.el.querySelector("select").selectedOptions[0]?.textContent === "Newest: ${name}.html"`), `the work of the agent of ${of}`);
    }
    await shot('artifacts');
    // The page that a change is being written for stays when a newer one appears. The arrows still go to others.
    const chosen = () => inViewer('a1', 'v.el.querySelector(".change input").placeholder');
    await inViewer('a1', '(v.el.querySelector(".change input").value = "make it", v.el.querySelector(".change input").oninput())');
    write(shop, 'third.html', '<h1>third</h1>');
    await inViewer('a1', 'v.refresh()');
    assert.equal(await chosen(), 'What should change in first.html?');
    await inViewer('a1', 'v.el.querySelector(\'[title="Newer"]\').click()');
    await until(async () => (await chosen()) !== 'What should change in first.html?', 'another page');
    fs.rmSync(path.join(shop, 'third.html'));
    await inViewer('a1', '(v.el.querySelector(".change input").value = "", v.el.querySelectorAll(".tools button")[1].click())');
    await until(async () => (await chosen()) === 'What should change in first.html?', 'the newest page of this agent again');
    const change = () => inViewer('a1', '(v.el.querySelector(".change input").value ||= "make it blue", v.el.querySelector(".change .send").click(), [v.el.querySelector(".change .send").textContent, v.el.querySelector(".status").textContent, v.el.querySelector(".change input").value].join("|"))');
    await app.run('setStatus(views.get("a1"), { state: "needs", message: "May I?" }); focusPane("a1")');
    assert.equal(await change(), 'Ask Claude|Claude waits for your answer first|make it blue', 'Enter would answer the question');
    await app.run('setStatus(views.get("a1"), { state: null, message: "" })');
    assert.equal(await change(), 'Ask Claude|Sent to Claude|');
    // Without the first word: the stand-in agent echoed the Escape of an earlier check, and the terminal reads Escape and I as one sign.
    await until(async () => (await app.screen()).replace(/\s+/g, '').includes(`${path.join(shop, 'first.html')}:makeitblue`.replace(/\s+/g, '')), 'the change in the terminal of the agent');
    // However narrow a terminal is, its 3D button stays, and no button leaves the title bar.
    await app.run('setStatus(views.get("a1"), { state: "needs", message: "May I?" })');
    for (const width of [600, 420, 300, 260, 232]) {
      await app.run(`views.get("a1").el.style.width = "${width}px"`);
      assert.equal(await app.run('(() => { const h = views.get("a1").el.querySelector("header"); const edge = h.getBoundingClientRect().right; return [...h.querySelectorAll("button")].filter((b) => b.offsetWidth && b.getBoundingClientRect().right > edge).length + " " + !!h.querySelector(".cad").offsetWidth; })()'), '0 true', `${width} pixels`);
    }
    for (const of of ['a1', ended]) await app.run(`setStatus(views.get("${of}"), { state: null, message: "" }); views.get("${of}").el.querySelector(".cad").click()`);
    assert.equal(await app.run('Lib.leaves(active.tree).some((p) => p.kind === "model")'), false);
    console.log('ok each terminal shows the work of its own agent, and a change is sent to that agent');
    // The button for waiting agents goes to one that asks, also when its pane was looked at before.
    await app.run('setStatus(views.get("a1"), { state: "needs", message: "May I?" }); views.get("a1").unread = false; renderSidebar()');
    await app.run('document.getElementById("next-unread").click()');
    assert.equal(await app.run('active.focus'), 'a1');
    await app.run(`setStatus(views.get("a1"), { state: null, message: "" }); closePane("${ended}")`);

    // A folder with brackets in its name, and one that is gone.
    await app.run('showWorkspace(workspaces[1])');
    await inPane('READY codex');
    assert.equal(started().pop()[1], odd);
    await app.run('showWorkspace(workspaces[2])');
    await inPane('is gone');
    assert.equal(await app.run('focusedView().running'), false);
    assert.ok(started().every(([who, dir]) => dir !== home && who !== 'agy'), 'no agent runs in the home folder, and the closed Gemini pane started none');
    assert.equal(fs.existsSync(path.join(data, 'planted')), false, "the repository's own gh.cmd did not run");
    console.log('ok agents start only in the right folder, and keys, clicks and closing do what they say');

    // ---- agents that were at work when the app went away ----
    const [cart, bolt, paint] = ['a', 'b', 'd'].map((c) => `${c.repeat(8)}-1111-4222-8333-444444444444`);
    fs.mkdirSync(path.join(home, '.claude', 'projects', 'shop'), { recursive: true });
    write(path.join(home, '.claude', 'projects', 'shop'), `${cart}.jsonl`, '');
    await app.run('showWorkspace(workspaces[0])');
    const third = await addCodex(); // the app never sees which conversation this one has
    await app.run(`views.get("a1").pane.sessionId = "${cart}"; setStatus(views.get("a1"), Lib.claudeStatus({ hook_event_name: "UserPromptSubmit", prompt: "Add a cart" }))`);
    await app.run(`views.get("o1").pane.sessionId = "${bolt}"; for (const id of ["o1", "${third}"]) { views.get(id).term.input("\\r", true); setStatus(views.get(id), { state: "needs", message: "Approval requested" }); }`);
    const stored = () => JSON.parse(fs.readFileSync(path.join(user, 'state.json'), 'utf8')).workspaces;
    await until(() => /"task":\{"state":"working","text":"Add a cart"\}/.test(JSON.stringify(stored()[0])) && /"task"/.test(JSON.stringify(stored()[1])), 'the work of each agent in the saved layout');
    assert.deepEqual(app.errors, []);
    await app.kill();
    const line = (id) => app.run(`(() => { const bar = views.get("${id}")?.body.querySelector(".ended"); return bar ? [...bar.children].map((c) => c.textContent).join("|") : ""; })()`);
    const runsOf = async (from, n) => (await until(() => started().length >= from + n && started().slice(from), `${n} agents started`, 30000)).map(([who, , args]) => `${who} ${args.replace(/^--settings \S+ /, '').replace(/ -c tui\S+/g, '').replace(/ ?(--model|-m) \S+/, '')}`).sort();
    let from = started().length;
    app = await start(user, env);
    // Each is back with its own conversation, and nothing was sent to it.
    assert.deepEqual(await runsOf(from, 2), [`claude --resume ${cart}`, 'codex resume --last']);
    assert.equal(await line('a1'), 'Claude was stopped while it was working: Add a cart. Continue?|Continue|Not now');
    assert.equal(await line(third), 'Codex was stopped while it waited for you. Ask it to go on in its conversation.|OK');
    const all = () => app.run('(() => { const b = document.getElementById("continue-all"); return b.hidden ? "" : b.textContent; })()');
    assert.equal(await all(), 'Continue all 2 agents', 'the one in the project that is not on screen counts too');
    if (process.env.CMUX_SHOTS) await app.cdp('Emulation.setDeviceMetricsOverride', { width: 1400, height: 860, deviceScaleFactor: 1, mobile: false });
    await shot('stopped');
    from = started().length;
    const goOn = await app.run('Lib.NOTES.goOn');
    await app.run('document.getElementById("continue-all").click()');
    assert.deepEqual(await runsOf(from, 2), [`claude --resume ${cart} ${goOn}`, `codex resume ${bolt} ${goOn}`]);
    assert.equal(`${await all()}${await line('a1')}${await line('o1')}${await app.run('active.name')}`, 'web shop');
    assert.equal(await app.run('views.get("o1").state'), 'working');
    // A window that is closed while Claude waits for an answer. The agents end with it, and that is not the end of their work.
    await app.run('setStatus(views.get("a1"), Lib.claudeStatus({ hook_event_name: "PermissionRequest", tool_name: "Bash" })); views.forEach((v) => (v.running = false))'); // so that no question holds up the closing
    assert.deepEqual(app.errors, []);
    await app.close();
    from = started().length;
    app = await start(user, env);
    await runsOf(from, 2);
    assert.equal(await line('a1'), 'Claude was stopped while it waited for you: Add a cart. Continue?|Continue|Not now');
    await app.run('[...views.get("a1").body.querySelectorAll(".ended button")][1].click()');
    assert.equal(await line('a1'), '');
    await until(() => !/"text":"Add a cart"/.test(JSON.stringify(stored())), 'the answer saved');
    // A prompt that the user types is new work, so the question goes.
    await app.run('views.get("a1").pane.task = { state: "working", text: "Add a cart" }; restart(views.get("a1"), true)');
    assert.match(await line('a1'), /Continue\?/);
    await app.run('setStatus(views.get("a1"), Lib.claudeStatus({ hook_event_name: "UserPromptSubmit", prompt: "Paint it red" }))');
    assert.equal(`${await line('a1')}${await app.run('views.get("a1").pane.task.text')}`, 'Paint it red');
    await app.run('setStatus(views.get("a1"), { state: "done", message: "Finished" })');
    assert.equal(await app.run('views.get("a1").pane.task'), undefined);
    console.log('ok stopped agents come back with their conversations after a crash and a close, and go on only after a click');

    // ---- a restart of the whole app, which one agent asks for while another waits for an answer ----
    const screenOf = (id) => app.run(`(() => { const b = views.get("${id}").term.buffer.active; return Array.from({ length: b.length }, (_, i) => b.getLine(i).translateToString(true)).join("").replace(/\\s+/g, " "); })()`);
    const told = (id, words) => until(async () => (await screenOf(id)).includes(words) && /SENT\s*>\s*$/.test(await screenOf(id)), `${id} is told: ${words}`);
    const waits = () => app.run('(() => { const box = document.getElementById("restarting"); return box.hidden ? "" : [...box.children].filter((c) => !c.hidden).map((c) => c.textContent).join("|"); })()');
    await until(async () => (await screenOf('a1')).includes('READY claude'), 'Claude started again', 30000);
    await app.run(`setStatus(views.get("a1"), Lib.claudeStatus({ hook_event_name: "UserPromptSubmit", prompt: "Paint it red" })); views.get("${third}").pane.sessionId = "${paint}"; setStatus(views.get("${third}"), { state: "needs", message: "Approval requested" })`);
    const [url, token] = JSON.parse(fs.readFileSync(path.join(data, 'address.json'), 'utf8'));
    assert.equal((await fetch(url, { method: 'POST' })).status, 403);
    assert.equal(await waits(), '', 'a request without the token does nothing');
    const answer = await fetch(url, { method: 'POST', headers: { 'X-Cmux-Token': token, 'X-Cmux-Pane': 'a1' } });
    assert.equal(`${answer.status} ${await answer.text()}`, `202 ${await app.run('Lib.NOTES.wrapUp')}\n`);
    await told('a1', 'end your turn');
    assert.equal(await waits(), 'cmux restarts when these agents have ended their turn: Claude in web shop|Cancel');
    await shot('restart');
    await app.run('document.querySelector("#restarting button:last-child").click()');
    await told('a1', 'was cancelled');
    assert.equal(await waits(), '');
    // Once more with the button. After the longest wait the user may restart without waiting, and here the agent ends its turn after all.
    await app.run('patience = 0; document.getElementById("restart-button").click()');
    await until(async () => (await waits()) === 'Still working: Claude in web shop. Restart anyway?|Restart anyway|Cancel', 'the offer to restart without waiting');
    assert.doesNotMatch(await screenOf(third), /cmux/, 'nothing is typed into an agent that waits for an answer');
    assert.deepEqual(app.errors, []);
    from = started().length;
    await app.run('setStatus(views.get("a1"), Lib.claudeStatus({ hook_event_name: "Stop", last_assistant_message: "Saved" }))');
    app = await app.next();
    assert.deepEqual(await runsOf(from, 2), [`claude --resume ${cart} ${goOn}`, `codex resume ${paint}`]);
    assert.equal(await line('a1'), '');
    assert.equal(await line(third), 'Codex was stopped while it waited for you. Continue?|Continue|Not now');
    await until(() => !/"go":true/.test(JSON.stringify(stored())), 'the mark used up');
    console.log('ok a restart tells the agents that work, waits for them, and only they go on by themselves');
    assert.deepEqual(app.errors, []);
    await inPane('READY');
    await app.run('views.forEach((v) => (v.running = false))');
    await app.close();
    console.log('PASS');
  } catch (err) {
    process.exitCode = 1; // First, because a question to an app that is gone gets no answer, and the test then ends here.
    console.error(err, app.errors, app.log());
    console.error(await app.screen().catch(() => ''));
    if (process.env.CMUX_SHOTS) await shot('fail').catch(() => {});
    await app.close().catch(() => {});
  }
  fs.rmSync(data, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
})();
