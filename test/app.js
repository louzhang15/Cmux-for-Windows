// End to end check of the real window with a real PowerShell.
const assert = require('node:assert');
const { execFileSync } = require('child_process');
const { pathToFileURL } = require('url');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { start, until, sleep } = require('./driver');
const { ANSWERS } = require('./answers');

(async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'cmux-win-test-'));
  const project = path.join(data, 'my project');
  fs.mkdirSync(project);
  execFileSync('git', ['init', '-q', '-b', 'feature-x', project]);
  const seed = { active: 0, solo: true, workspaces: [
    { name: 'one', cwd: project, tree: { id: 'p1', kind: 'shell' }, focus: 'p1' },
    { name: 'two', cwd: data, tree: { id: 'p9', kind: 'choose' }, focus: 'p9' },
  ] };
  fs.writeFileSync(path.join(data, 'state.json'), JSON.stringify(seed));
  // Stand-ins that print their arguments, so the test never starts a real agent.
  const fakes = path.join(data, 'fakes');
  fs.mkdirSync(fakes);
  fs.writeFileSync(path.join(fakes, 'gh.cmd'), '@echo {"number":7,"state":"OPEN","url":"https://github.com/o/r/pull/7"}\r\n');
  for (const [agent, answer] of Object.entries(ANSWERS)) fs.writeFileSync(path.join(fakes, `usage-${agent}`), answer);
  for (const [name, ask, agent] of [['codex', 'app-server', 'codex'], ['agy', 'usage', 'gemini']]) {
    fs.writeFileSync(path.join(fakes, `${name}.cmd`), `@if "%~1"=="${ask}" (type "%~dp0usage-${agent}" & exit /b)\r\n@echo ARGS %* END\r\n`);
  }
  // This stand-in Claude is signed out while the file "signed-out" exists.
  const signedOut = path.join(fakes, 'signed-out');
  fs.writeFileSync(path.join(fakes, 'claude.cmd'), [
    '@if "%~1 %~2"=="-p /usage" (type "%~dp0usage-claude" & exit /b)',
    '@if "%~1 %~2"=="auth status" if exist "%~dp0signed-out" exit /b 1',
    // A sign-in takes two seconds, so a second pane starts while the first is still signing in.
    '@if "%~1 %~2"=="auth login" (echo x>>"%~dp0sign-ins" & ping -n 3 127.0.0.1 >nul & del "%~dp0signed-out")',
    '@echo ARGS %* END',
    '',
  ].join('\r\n'));
  const pathKey = Object.keys(process.env).find((k) => k.toLowerCase() === 'path');
  // A separate home folder, because starting Codex or Gemini links skills into it.
  const home = path.join(data, 'home');
  const saved = path.join(home, '.claude', 'skills', 'saved-skill');
  fs.mkdirSync(home);
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ projects: { [project]: {} } }));
  fs.mkdirSync(saved, { recursive: true });
  fs.mkdirSync(path.join(home, '.codex'));
  // The folders the agents write their records to, as on a computer where they have run. The progress tree watches them.
  for (const records of ['.claude/projects/kept', '.gemini/antigravity']) fs.mkdirSync(path.join(home, records), { recursive: true });
  // Claude goes on only with a session it has a record of. These two are resumed below.
  for (const c of 'ae') fs.writeFileSync(path.join(home, '.claude', 'projects', 'kept', `${c.repeat(8)}-1111-4222-8333-444444444444.jsonl`), '');
  fs.writeFileSync(path.join(home, '.codex', 'models_cache.json'), JSON.stringify({ models: [{ slug: 'gpt-test', display_name: 'GPT Test', visibility: 'list', priority: 1 }] }));
  fs.writeFileSync(path.join(saved, 'SKILL.md'), '---\nname: saved-skill\ndescription: Saves things.\n---\n');
  // CMUX_SPEECH makes the recognizer a stand-in that reports how much sound it was given.
  const env = { ...process.env, [pathKey]: `${fakes};${process.env[pathKey]}`, USERPROFILE: home, LOCALAPPDATA: path.join(data, 'local'), APPDATA: path.join(data, 'roaming'), CMUX_SPEECH: 'fake' };
  // A stand-in microphone, so the test never opens the real one. It plays half a second of silence, 1.5 seconds of a tone, then silence.
  const tone = Float32Array.from({ length: 48000 * 3.5 }, (_, i) => (i > 24000 && i < 96000 ? 0.3 * Math.sin(i / 20) : 0));
  const wav = Buffer.alloc(44 + tone.length * 2);
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + tone.length * 2, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(48000, 24); wav.writeUInt32LE(96000, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(tone.length * 2, 40);
  tone.forEach((sample, i) => wav.writeInt16LE(Math.round(sample * 32767), 44 + i * 2));
  fs.writeFileSync(path.join(data, 'tone.wav'), wav);
  const mic = ['--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${path.join(data, 'tone.wav')}%noloop`];
  // The app adds itself to the Start menu of this stand-in profile.
  const startMenu = path.join(env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs');
  fs.mkdirSync(startMenu, { recursive: true });
  let app = await start(data, env, true, mic);
  const has = (text) => until(async () => (await app.screen()).includes(text), text);
  const line = async (text) => { await app.type(text); await app.run('cmux.write(active.focus, "\\r")'); };
  try {
    await has('my project>');
    await until(() => app.run('document.querySelector(".ws .meta")?.textContent === "feature-x"'), 'git branch');
    console.log('ok shell opens in the workspace folder, branch shown');

    assert.equal(await app.run('document.querySelector(".pr").textContent + " " + document.querySelector(".pr").href'), 'Pull request #7, open https://github.com/o/r/pull/7');
    await line('$l = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0); $l.Start(); "port=" + $l.LocalEndpoint.Port');
    const [, listening] = await until(async () => (await app.screen()).match(/^port=(\d+)/m), 'listener');
    await app.run('refreshWorkspaces()');
    assert.equal(await app.run('document.querySelector(".ws .ports").textContent'), `Ports ${listening}`);
    assert.equal(await app.run('document.querySelectorAll(".ports, .pr").length'), 1 + 1); // workspace two has neither
    await line('$l.Stop()');
    await until(async () => { await app.run('refreshWorkspaces()'); return app.run('!document.querySelector(".ports")'); }, 'a closed port leaves the sidebar');
    console.log('ok pull request and listening port shown');

    const link = path.join(startMenu, 'cmux for Windows.lnk');
    const read = `$s = (New-Object -ComObject WScript.Shell).CreateShortcut('${link}'); $s.TargetPath + '|' + $s.Arguments + '|' + $s.IconLocation`;
    const [target, args, icon] = execFileSync('powershell', ['-NoProfile', '-Command', read], { encoding: 'utf8' }).trim().split('|');
    const root = path.join(__dirname, '..');
    assert.equal(target.toLowerCase(), require('electron').toLowerCase());
    assert.equal(args, `"${root}"`);
    assert.equal(icon, `${path.join(root, 'icon.ico')},0`);
    console.log('ok the Start menu entry starts this app, with its icon');

    // The other project's terminal is shown small at the side, and a click zooms it in at its old size.
    const cols = await app.run('views.get("p1").term.cols');
    await app.run('showWorkspace(workspaces[1])');
    await until(() => app.run('document.querySelectorAll("#strip .thumb").length === 1 && !document.getElementById("strip").hidden'), 'strip with the other terminal');
    assert.equal(await app.run('[...document.querySelector("#strip .cap").children].map((c) => c.textContent).join("|")'), 'one|Terminal||');
    await app.run('setStatus(views.get("p1"), { state: "working", message: "cut the hole" })');
    assert.equal(await app.run('[...document.querySelector("#strip .cap").children].map((c) => c.textContent).join("|")'), 'one|Terminal|Working|cut the hole');
    await app.run('setStatus(views.get("p1"), { state: null, message: "" })');
    await app.run('document.getElementById("overview").click()');
    assert.equal(await app.run('document.querySelectorAll(".overview .thumb").length'), 2); // the terminal, and project two, which has none
    assert.equal(await app.run('document.querySelector(".overview .thumb.off b").textContent'), 'two');
    await app.run('document.querySelector(".overview .thumb").click()');
    await until(() => app.run('active.name === "one" && !document.querySelector(".overview") && document.getElementById("strip").hidden && views.get("p1").el.parentNode === stage'), 'zoomed in');
    await sleep(300);
    assert.equal(await app.run('views.get("p1").term.cols'), cols);
    console.log('ok all terminals are shown at once, and a click zooms one in');

    // Without "fill the window", each open project has its own share of the window. A click in one makes it the current project.
    await app.key('F', 10, 70);
    const shares = () => app.run('["p1", "p9"].map((id) => views.get(id).el.style.left + " " + views.get(id).el.style.width + " " + views.get(id).el.classList.contains("hidden")).join()');
    await until(async () => (await shares()) === '0% 50% false,50% 50% false', 'two projects side by side');
    assert.equal(await app.run('document.getElementById("strip").hidden'), true);
    const [cx, cy] = await app.run('(() => { const b = views.get("p9").el.querySelector(".chooser h2").getBoundingClientRect(); return [b.x + 20, b.y + 10]; })()');
    for (const type of ['mousePressed', 'mouseReleased']) await app.cdp('Input.dispatchMouseEvent', { type, x: cx, y: cy, button: 'left', clickCount: 1 });
    assert.equal(await app.run('active.name + "|" + active.focus'), 'two|p9');
    assert.equal(await shares(), '0% 50% false,50% 50% false');
    await app.key('ArrowLeft', 3, 37); // Ctrl+Alt+Left goes to the project on the left
    assert.equal(await app.run('active.name + "|" + active.focus'), 'one|p1');
    await until(() => app.run(`views.get("p1").term.cols < ${cols} - 20`), 'the terminal fits its half of the window');
    await app.run('views.get("p1").el.querySelector(".fill").click()');
    await until(async () => (await shares()).startsWith('0% 100% false') && (await shares()).endsWith('true'), 'one project fills the window again');
    await until(() => app.run(`views.get("p1").term.cols === ${cols}`), 'the terminal is back at its full width');
    console.log('ok open projects share the window side by side, and one can fill it');

    // The arrow left of a project unfolds its running terminals. A click on one goes to it.
    const threads = () => app.run('[...document.querySelectorAll("#workspaces > li")].map((li) => [...li.querySelectorAll(".threads li")].map((t) => [...(t.firstElementChild?.children || [t])].map((c) => c.textContent).join("|")).join(" / "))');
    assert.deepEqual(await threads(), ['', '']);
    for (const n of [1, 2]) await app.run(`document.querySelector("#workspaces > li:nth-child(${n}) .ws-arrow").click()`);
    assert.equal(await app.run('document.activeElement.className + " " + document.activeElement.getAttribute("aria-expanded")'), 'ws-arrow true');
    assert.deepEqual(await threads(), ['Terminal|', 'Nothing is running here.']);
    await app.run('setStatus(views.get("p1"), { state: "working", message: "cut the hole" })');
    assert.deepEqual(await threads(), ['Terminal|Working|cut the hole', 'Nothing is running here.']);
    await app.run('setStatus(views.get("p1"), { state: null, message: "" })');
    await app.run('showWorkspace(workspaces[1])');
    await app.run('document.querySelector(".threads button").click()');
    assert.equal(await app.run('active.name + " " + active.focus + " " + views.get("p1").el.contains(document.activeElement)'), 'one p1 true');
    await app.run('document.querySelector(".ws-arrow").click()');
    assert.deepEqual(await threads(), ['', 'Nothing is running here.']);
    await app.run('focusPane("p1")');
    console.log('ok the arrow of a project lists its running terminals, and a click goes to one');

    await app.key('B', 10, 66);
    assert.equal(await app.run('document.getElementById("sidebar").offsetWidth + " " + getComputedStyle(document.getElementById("recent")).display'), '46 none');
    await app.run('document.getElementById("hide-sidebar").click()');
    assert.equal(await app.run('document.getElementById("sidebar").offsetWidth > 200 && document.getElementById("hide-sidebar").title'), 'Hide the sidebar (Ctrl+Shift+B)');
    await until(() => app.run(`views.get("p1").term.cols === ${cols}`), 'the terminal is back at its width beside the sidebar');
    console.log('ok the sidebar folds away and comes back');

    // A pane as narrow as one of four projects on a laptop keeps every button of its title bar, and its letters shrink.
    await app.run('views.get("p1").el.style.width = "420px"');
    await until(() => app.run('views.get("p1").term.options.fontSize === 10'), 'smaller letters in a narrow terminal');
    assert.equal(await app.run('(() => { const h = views.get("p1").el.querySelector("header"); const edge = h.getBoundingClientRect().right; return [...h.querySelectorAll("button")].filter((b) => b.offsetWidth && b.getBoundingClientRect().right > edge).length + " " + !!h.querySelector(".fill").offsetWidth; })()'), '0 true');
    await app.run('layout()');
    await until(() => app.run(`views.get("p1").term.options.fontSize === 13 && views.get("p1").term.cols === ${cols}`), 'the usual letters at full width');
    console.log('ok a narrow pane keeps its buttons and fits more letters in a line');

    // Speak opens a box in the pane and listens. The phrase from the microphone is written into the box once it ends.
    await app.run('focusedView().el.querySelector("header button[title^=Say]").click()');
    assert.equal(await app.run('document.activeElement === focusedView().box.querySelector("textarea")'), true);
    const heard = () => app.run('focusedView().box.querySelector("textarea").value');
    await until(async () => /^hearing \d\.\d s$/.test(await heard()), 'a draft of the phrase while it is still being said');
    await until(async () => /^heard 2\.\d s$/.test(await heard()), 'the phrase from the microphone, written into the box'); // 1.5 s of tone, 0.3 s before it and the 0.7 s pause
    assert.equal(await app.run('focusedView().box.querySelector(".mic").getAttribute("aria-pressed") + " " + focusedView().box.querySelector(".note").textContent'), 'true Listening. Your words appear as you speak.');
    // Typed words join the spoken ones, and Enter sends both.
    await app.run('focusedView().box.querySelector("textarea").value = "echo"');
    await app.type(' spoken-words');
    await app.key('Enter', 0, 13);
    await until(async () => /^spoken-words$/m.test(await app.screen()), 'spoken prompt sent');
    assert.equal(await app.run('focusedView().box'), null);
    // Enter in the middle of a phrase waits for its words and sends them too.
    await app.key('M', 10, 77);
    await until(() => app.run('+focusedView().box?.querySelector(".mic").style.getPropertyValue("--level") > 0.2'), 'the tone is heard');
    await sleep(500); // Less than a fifth of a second of sound counts as a click, not as speech.
    await app.run('focusedView().box.querySelector("textarea").value = "echo cut-short:"');
    await app.key('Enter', 0, 13);
    await until(async () => /^cut-short:\s+heard\s+\d\.\d\s+s$/m.test(await app.screen()), 'the phrase being said is sent as well');
    await app.key('M', 10, 77);
    assert.equal(await app.run('!!focusedView().box'), true);
    await app.key('Escape', 0, 27);
    assert.equal(await app.run('focusedView().box'), null);
    console.log('ok the Speak box listens, writes each phrase into the box and sends it to the terminal');

    // The skills panel lists the shared skills. A search hides the others, and a click names the skill in the prompt.
    await app.run('document.getElementById("skills-button").click()');
    await until(() => app.run('document.querySelectorAll("#skills button").length === 1'), 'skills list');
    assert.equal(await app.run('document.querySelector("#skills button").textContent'), 'saved-skillSaves things.');
    await app.run('(() => { const i = document.querySelector("#skills input"); i.value = "zzz"; i.oninput(); })()');
    assert.equal(await app.run('getComputedStyle(document.querySelector("#skills button")).display'), 'none');
    await app.run('(() => { const i = document.querySelector("#skills input"); i.value = "SAVES"; i.oninput(); i.onkeydown({ key: "Enter" }); })()');
    await until(async () => (await app.screen()).includes('Use the saved-skill skill to'), 'skill named in the prompt');
    assert.equal(await app.run('document.getElementById("skills").open'), false);
    await app.run('cmux.write(active.focus, "\\x1b")');
    await app.run('document.getElementById("help-button").click()');
    assert.match(await app.run('document.getElementById("help").open && document.getElementById("help").textContent'), /Speak\./);
    await app.run('document.getElementById("help").close()');
    console.log('ok the skills panel names a skill in the prompt, and the help panel opens');

    // The circles in the sidebar and the panel behind them show what each agent's program answered.
    const usageLabel = () => app.run('document.getElementById("usage-button").getAttribute("aria-label")');
    await until(async () => (await usageLabel()) === 'Usage. Claude 28% used, Codex 85% used, Gemini 21% used', 'usage of the three plans');
    await app.run('document.getElementById("usage-button").click()');
    await until(() => app.run('!asking'), 'fresh figures');
    assert.deepEqual(await app.run('[...document.querySelectorAll("#usage .limit")].map((l) => l.children[0].textContent + ": " + l.children[1].textContent + (l.matches(".high") ? " !" : ""))'), [
      'Session: 6% used, 94% left', 'Week: 28% used, 72% left', 'Week, Fable only: 46% used, 54% left', 'Session: 85% used, 15% left !', 'Week: 3% used, 97% left', 'Session: 0% used, 100% left', 'Week: 21% used, 79% left']);
    // An agent that stops answering keeps its last figures.
    fs.writeFileSync(path.join(fakes, 'usage-codex'), 'not signed in');
    await app.run('refreshUsage()');
    assert.match(await usageLabel(), /Codex 85% used/);
    await app.run('document.getElementById("usage").close()');
    console.log('ok the usage circles and panel show the session and the week of each plan');

    await line('echo ("a" + "b" * 3)');
    await has('abbb');
    const before = await app.run('cmux.paste()');
    // The paste check writes to the clipboard. It is left out while the clipboard holds an image, which it would destroy.
    if (before.image) console.log('SKIPPED the paste check: the clipboard holds an image');
    else {
      await app.run('cmux.copy("echo pasted-once")');
      await until(async () => (await app.run('cmux.paste()')).text === 'echo pasted-once', 'the text on the clipboard'); // Windows can take a moment
      await app.key('V', 2, 86); // Ctrl+V with Caps Lock on
      await has('echo pasted-once');
      await sleep(300);
      assert.equal((await app.screen()).match(/pasted-once/g).length, 1);
      await app.run(`cmux.copy(${JSON.stringify(before.text)})`);
      await app.key('c', 2, 67);
      console.log('ok typing, and one paste with Caps Lock on');
    }

    await line('1..30000 | % { "row $_" }; echo flood-end');
    await until(async () => /row 30000\s+flood-end/.test(await app.screen()), 'flood', 60000);
    assert.equal((await app.screen()).match(/^row 29\d{3}$/gm).length, 1000);
    console.log('ok 30,000 lines arrive complete');

    await app.key('D', 10, 68);
    assert.equal(await app.run('Lib.leaves(active.tree).length'), 2);
    // A click on the start screen's heading must leave the number keys working.
    const [hx, hy] = await app.run('(() => { const b = focusedView().el.querySelector(".chooser h2").getBoundingClientRect(); return [b.x + 20, b.y + 10]; })()');
    for (const type of ['mousePressed', 'mouseReleased']) await app.cdp('Input.dispatchMouseEvent', { type, x: hx, y: hy, button: 'left', clickCount: 1 });
    await app.key('4', 0, 52);
    await has('my project>');
    await app.key('E', 10, 69);
    await app.key('5', 0, 53);
    assert.equal(await app.run('document.querySelectorAll("webview").length'), 1);
    await app.run('focusPane("p1")');
    console.log('ok splits and browser pane');

    const port = JSON.parse(fs.readFileSync(path.join(data, 'claude-hooks.json'))).hooks.Stop[0].hooks[0].url;
    assert.equal((await fetch(port, { method: 'POST', body: '{}' })).status, 403);
    await app.key('2', 2, 50); // workspace two
    await app.run(`views.get('p1').pane.kind = 'claude'`);
    const post = (o) => app.run(`cmux.write('p1', ${JSON.stringify(`irm ${port} -Method Post -Headers @{'X-Cmux-Token'=$env:CMUX_TOKEN;'X-Cmux-Pane'=$env:CMUX_PANE} -Body '${JSON.stringify(o)}'\r`)})`);
    const id = '11111111-2222-3333-4444-555555555555';
    await post({ hook_event_name: 'UserPromptSubmit', prompt: 'do it', session_id: id });
    await until(() => app.run(`views.get('p1').state === 'working'`), 'working');
    await post({ hook_event_name: 'PermissionRequest', tool_name: 'Bash' });
    await until(() => app.run(`views.get('p1').state === 'needs' && views.get('p1').unread`), 'needs');
    assert.equal(await app.run('document.querySelector(".ws").classList.contains("unread")'), true);
    await app.key('U', 10, 85);
    assert.equal(await app.run('active.focus + views.get("p1").unread'), 'p1false');
    // The ring of an agent that asks stays while its pane is looked at, until the question is answered.
    const ring = () => app.run('getComputedStyle(views.get("p1").el, "::after").animationName');
    assert.equal(await ring(), 'asking');
    await app.run('setStatus(views.get("p1"), { state: "working" })');
    assert.equal(await ring(), 'none');
    await app.run('setStatus(views.get("p1"), { state: "needs" })');
    await post({ hook_event_name: 'Stop' });
    await until(() => app.run(`views.get('p1').state === 'done'`), 'done');
    // A page that Claude wrote lights up the 3D button of its terminal.
    await post({ hook_event_name: 'PostToolUse', tool_name: 'Write', tool_input: { file_path: path.join(data, 'plan.html') } });
    await until(() => app.run(`views.get('p1').pane.made?.[0].file === ${JSON.stringify(path.join(data, 'plan.html'))} && views.get('p1').el.querySelector('.cad.new')?.title.endsWith('plan.html, which Claude just made')`), 'the page that Claude made');
    await app.run(`setStatus(views.get('p1'), { state: null, message: '' }); delete views.get('p1').pane.made; views.get('p1').pane.kind = 'shell'`);
    console.log('ok hook status, waiting mark and jump');

    assert.deepEqual(app.errors, []);
    await app.close();
    app = await start(data, env, true, mic);
    assert.equal(await app.run('Lib.leaves(workspaces[0].tree).map((p) => p.kind).join()'), 'shell,shell,browser');
    assert.equal(await app.run('Lib.leaves(workspaces[0].tree)[0].sessionId'), id);
    await has('my project>');
    console.log('ok layout and session survive a restart');

    const launch = async (digit, shown = /ARGS (.*) END/, model) => {
      await app.key('D', 10, 68);
      if (model) await app.run(`focusedView().pane.model = ${JSON.stringify(model)}`);
      await app.key(String(digit), 0, 48 + digit);
      const [, args] = await until(async () => (await app.screen()).replace(/\n/g, '').match(shown), `agent ${digit}`);
      const title = await app.run('focusedView().el.querySelector(".title").textContent');
      await app.key('W', 10, 87);
      return `${title}: ${args}`;
    };
    const linked = path.join(home, '.agents', 'skills', 'saved-skill', 'SKILL.md');
    assert.doesNotMatch(await launch(1), /danger|full access/);
    assert.equal(fs.existsSync(linked), false);
    for (const digit of [2, 3]) assert.doesNotMatch(await launch(digit), /danger|full access/);
    assert.equal(fs.existsSync(linked), true);
    console.log('ok starting Codex shares the skills saved in Claude');
    fs.writeFileSync(signedOut, '');
    for (let pane = 0; pane < 2; pane++) {
      await app.key('D', 10, 68);
      await app.key('1', 0, 49);
    }
    const started = `[...views.values()].filter((v) => v.term && /ARGS --settings/.test(Array.from({ length: v.term.buffer.active.length }, (_, i) => v.term.buffer.active.getLine(i).translateToString(true)).join(''))).length`;
    await until(async () => (await app.run(started)) === 2, 'two Claude panes after one sign-in');
    assert.equal(fs.readFileSync(path.join(fakes, 'sign-ins'), 'utf8').trim(), 'x');
    for (let pane = 0; pane < 2; pane++) await app.key('W', 10, 87);
    console.log('ok two signed-out Claude panes share one sign-in, then both run');
    assert.match(await launch(6), /^Claude: --settings .* --resume --model claude-opus-5-6$/); // no model chosen, so the usual one
    assert.match(await launch(7), /^Codex: resume -c tui\.notifications=true/);
    assert.match(await launch(8), /^Gemini: -i \/resume$/);
    console.log('ok each agent can start on its list of earlier sessions');

    // One triangle, 10 wide, 20 deep and 0 high.
    const stl = path.join(project, 'part.stl');
    fs.writeFileSync(stl, 'solid t\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 10 0 0\nvertex 0 20 0\nendloop\nendfacet\nendsolid t\n');
    // An agent starts without a 3D pane. The 3D button in its title bar opens the project's model next to it.
    await app.run('showWorkspace(workspaces[0])');
    const modelPanes = () => app.run('Lib.leaves(active.tree).filter((p) => p.kind === "model").length');
    const modelView = '[...views.values()].find((v) => v.pane.kind === "model")';
    const modelStatus = () => app.run(`${modelView}?.el.querySelector(".status").textContent`);
    await app.key('D', 10, 68);
    await app.key('2', 0, 50);
    await until(async () => /ARGS .*END/.test((await app.screen()).replace(/\n/g, '')), 'agent started');
    assert.equal(await modelPanes(), 0);
    await app.run('focusedView().el.querySelector(".cad").click()');
    await until(async () => (await modelStatus()) === '1 triangles, 10 \u00D7 20 \u00D7 0', '3D model drawn next to the agent', 30000);
    assert.equal(await modelPanes(), 1);
    assert.equal(await app.run('focusedView().pane.kind + " " + focusedView().el.querySelector(".cad").getAttribute("aria-pressed")'), 'codex true');
    assert.equal(await app.run(`${modelView}.el.querySelector("select").selectedOptions[0].textContent`), 'Newest: part.stl');
    fs.writeFileSync(stl, fs.readFileSync(stl, 'utf8').replace('vertex 10 0 0', 'vertex 30 0 0'));
    await until(async () => (await modelStatus()) === '1 triangles, 30 \u00D7 20 \u00D7 0', 'changed model drawn again');
    // A newer file takes over, because the pane follows the newest model.
    fs.writeFileSync(path.join(project, 'next.stl'), fs.readFileSync(stl, 'utf8').replace('vertex 30 0 0', 'vertex 40 0 0'));
    await until(async () => (await modelStatus()) === '1 triangles, 40 \u00D7 20 \u00D7 0', 'newest model drawn');
    // A web page is on the other tab. It may use its own files, and must not read others.
    const page = (what) => app.run(`${modelView}.el.querySelector("webview").executeJavaScript(${JSON.stringify(what)})`);
    const pressed = () => app.run(`${modelView}.el.querySelector(".tools [aria-pressed=true]").textContent`);
    fs.writeFileSync(path.join(project, 'look.css'), 'h1 { color: rgb(1, 2, 3) }');
    const html = path.join(project, 'report.html');
    fs.writeFileSync(html, '<link rel="stylesheet" href="look.css"><h1>First</h1><iframe src="../state.json"></iframe><script>fetch("../state.json").then(() => (window.got = "read"), () => (window.got = "blocked"))</script>');
    await until(async () => (await pressed()) === 'Artifacts 1' && (await page('window.got').catch(() => '')), 'the web page, as the newest work');
    assert.equal(await page('[window.got, getComputedStyle(document.querySelector("h1")).color, document.querySelector("iframe").contentDocument?.body?.textContent || ""].join("|")'), 'blocked|rgb(1, 2, 3)|');
    fs.writeFileSync(html, '<h1>Second</h1>');
    await until(async () => (await page('document.querySelector("h1").textContent').catch(() => '')) === 'Second', 'changed page shown again');
    await app.run(`${modelView}.el.querySelector(".tools button").click()`);
    await until(async () => (await pressed()) === '3D 2' && (await app.run(`${modelView}.el.querySelector("webview").hidden`)), 'the 3D tab');
    await app.run(`${modelView}.el.querySelector('[title="Older"]').click()`);
    await until(async () => (await modelStatus()) === '1 triangles, 30 \u00D7 20 \u00D7 0', 'the older model');
    // Open shows it on the whole screen, and Esc in the page or Close goes back.
    const opener = `${modelView}.el.querySelector(".tools > button:last-child")`;
    const [ox, oy] = await app.run(`(() => { const b = ${opener}.getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; })()`);
    for (const type of ['mousePressed', 'mouseReleased']) await app.cdp('Input.dispatchMouseEvent', { type, x: ox, y: oy, button: 'left', clickCount: 1 });
    await until(() => app.run(`document.fullscreenElement?.className === "model" && ${opener}.textContent === "Close"`), 'the whole screen');
    await app.run(`${modelView}.el.querySelector("webview").sendInputEvent({ type: "keyDown", keyCode: "Escape" })`);
    await until(() => app.run('!document.fullscreenElement'), 'Esc in the page');
    for (const type of ['mousePressed', 'mouseReleased']) await app.cdp('Input.dispatchMouseEvent', { type, x: ox, y: oy, button: 'left', clickCount: 1 });
    await until(() => app.run('!!document.fullscreenElement'), 'the whole screen again');
    await app.run(`${opener}.click()`);
    await until(() => app.run(`!document.fullscreenElement && ${opener}.textContent === "Open"`), 'back in the window');
    fs.rmSync(html);
    await app.run('focusPane(Lib.leaves(active.tree).find((p) => p.kind === "codex").id)');
    // A second click on the 3D button closes the model.
    await app.run('focusedView().el.querySelector(".cad").click()');
    assert.equal(await modelPanes(), 0);
    assert.equal(await app.run('focusedView().pane.kind + " " + focusedView().el.querySelector(".cad").getAttribute("aria-pressed")'), 'codex false');
    // The agent's model list is in its title bar. Picking a model restarts the agent with it.
    await app.run('focusPane(Lib.leaves(active.tree).find((p) => p.kind === "codex").id)');
    await until(() => app.run('focusedView().pane.kind === "codex" && focusedView().el.querySelectorAll(".pick option").length === 2'), 'Codex model list');
    assert.equal(await app.run('[...focusedView().el.querySelector(".pick").options].map((o) => o.textContent).join()'), 'GPT Test (default),GPT Test (newest)');
    // A click on the list of a pane that is not the focused one must leave the list open, so it keeps the focus.
    await app.run('focusPane(Lib.leaves(active.tree).find((p) => p.kind !== "codex").id)');
    // A pane of 300 pixels or less has no room for the list, so the window is made wider here.
    assert.equal(await app.run('[...views.values()].find((v) => v.pane.kind === "codex").el.querySelector(".pick").offsetWidth'), 0);
    await app.cdp('Emulation.setDeviceMetricsOverride', { width: 1600, height: 900, deviceScaleFactor: 1, mobile: false });
    await until(() => app.run('[...views.values()].find((v) => v.pane.kind === "codex").el.querySelector(".pick").offsetWidth > 0'), 'model list in a wider window');
    assert.equal(await app.run('(() => { const v = [...views.values()].find((v) => v.pane.kind === "codex"); const p = v.el.querySelector(".pick"); p.focus(); return document.activeElement === p && active.focus === v.pane.id; })()'), true);
    const pickModel = (value) => app.run(`(() => { const p = focusedView().el.querySelector(".pick"); p.value = ${JSON.stringify(value)}; p.onchange(); })()`);
    const restarted = async (shown) => (await until(async () => (await app.screen()).replace(/\n/g, '').match(shown), String(shown)))[1];
    await pickModel('gpt-test');
    assert.match(await restarted(/ARGS (.*gpt-test) END/), /^-c tui\.notifications=true .*always -m gpt-test$/);
    await app.run('focusedView().pane.used = true');
    await pickModel('');
    assert.match(await restarted(/ARGS (resume --last .*?) END/), /^resume --last -c tui\.notifications=true .*always -m gpt-test$/); // the usual model
    await app.key('W', 10, 87);
    assert.match(await launch(1, undefined, 'opus'), /^Claude: --settings .* --model opus$/);
    assert.match(await launch(3, undefined, 'gemini-x'), /^Gemini: --model gemini-x$/);
    assert.doesNotMatch(await launch(3, undefined, "x'; calc; '"), /calc/); // Not a model name, so it never reaches the command line.
    await app.cdp('Emulation.clearDeviceMetricsOverride');
    fs.rmSync(stl);
    fs.rmSync(path.join(project, 'next.stl'));
    console.log('ok the 3D button shows the models and web pages of the project next to the agent, following the newest file');
    console.log('ok the model picker restarts the agent with the chosen model');
    await app.run('window.confirm = () => false; document.getElementById("full-access").click()');
    assert.equal(await app.run('fullAccess'), false);
    await app.run('window.confirm = () => true; document.getElementById("full-access").click()');
    assert.match(await launch(1), /^Claude \(full access\): --settings .*--dangerously-skip-permissions/);
    assert.match(await launch(2), /^Codex \(full access\): .*--dangerously-bypass-approvals-and-sandbox/);
    assert.match(await launch(3), /^Gemini \(full access\): --dangerously-skip-permissions/);
    await app.run('saveNow()');
    await until(() => JSON.parse(fs.readFileSync(path.join(data, 'state.json'))).fullAccess === true, 'saved choice');
    console.log('ok full access is off until confirmed, then reaches all three agents');
    await app.run('document.getElementById("new-workspace").click()');
    await until(() => app.run('document.querySelectorAll("#projects button").length === 2'), 'project list');
    assert.equal(await app.run('document.querySelector("#projects small").textContent'), fs.realpathSync.native(project));
    await app.run('document.querySelector("#projects button").click()');
    await until(() => app.run('active.cwd.toLowerCase() === document.querySelector("#projects small").textContent.toLowerCase() && !document.getElementById("projects").open'), 'workspace for the listed folder');
    const count = await app.run('workspaces.length');
    assert.equal(await app.run('document.getElementById("new-workspace").textContent'), await app.run('active.name + " \u25BE"'));
    await app.run('document.getElementById("new-workspace").click()');
    await until(() => app.run('document.getElementById("projects").open'), 'dropdown');
    assert.match(await app.run('document.querySelector("#projects button").textContent'), /\(open\)/);
    // Real key presses, because a search box once took text that was put in and no typing.
    const found = () => app.run('document.querySelector("#projects input").value + ": " + [...document.querySelectorAll("#projects button:not([hidden])")].map((b) => b.firstChild.textContent).join() + (document.querySelector("#projects .none").hidden ? "" : ", none")');
    const press = async (key) => {
      await app.cdp('Input.dispatchKeyEvent', { type: 'keyDown', key, text: key === 'Enter' ? '\r' : key });
      await app.cdp('Input.dispatchKeyEvent', { type: 'keyUp', key });
    };
    await app.run('document.querySelector("#projects input").focus()');
    for (const c of 'zz') await press(c);
    assert.equal(await found(), 'zz: Other folder, none');
    await app.run('document.querySelector("#projects input").select()');
    for (const c of 'MY PROJ') await press(c);
    assert.match(await found(), /^MY PROJ: my project \(open\),Other folder$/);
    await press('Enter');
    await until(() => app.run('!document.getElementById("projects").open'), 'dropdown closed');
    assert.equal(await app.run('workspaces.length'), count, 'an open project is shown, not opened twice');
    console.log('ok the project dropdown lists the folders, searches them, and goes back to an open project');

    // The folder button in a terminal's title bar moves that one terminal to the chosen project.
    const mover = await app.run('[...views.values()].find((v) => v.ws === active && v.pane.kind === "shell").pane.id');
    await app.run(`views.get("${mover}").el.querySelector(".where").click()`);
    await until(() => app.run('document.getElementById("projects").open && document.querySelectorAll("#projects button").length === 2'), 'project list of a terminal');
    const moveTo = await app.run('document.querySelector("#projects small").textContent');
    await app.run('document.querySelector("#projects button").click()');
    await until(() => app.run(`views.get("${mover}")?.pane.cwd === ${JSON.stringify(moveTo)} && views.get("${mover}").el.querySelector(".where")?.textContent === folderName(${JSON.stringify(moveTo)})`), 'terminal moved to the chosen project');
    assert.equal(await app.run('workspaces.length'), count, 'moving a terminal opens no new project');
    console.log('ok a terminal moves to another project from its title bar');

    // Closing a project puts it in the sidebar's list of recent projects, and one click opens it again.
    const again = await app.run('active.cwd');
    await app.run('closeWorkspace(active)');
    await until(() => app.run(`[...document.querySelectorAll("#recent button")].some((b) => b.title.startsWith(${JSON.stringify(again)}))`), 'closed project among the recent ones');
    await app.run(`[...document.querySelectorAll("#recent button")].find((b) => b.title.startsWith(${JSON.stringify(again)})).click()`);
    assert.equal(await app.run('active.cwd + "|" + focusedView().pane.kind'), `${again}|choose`);
    assert.equal(await app.run(`[...document.querySelectorAll("#recent button")].some((b) => b.title.startsWith(${JSON.stringify(again)}))`), false, 'an open project is not listed as recent');
    console.log('ok a recent project opens with one click, on the choice of agent');

    // A project that another program records while this window is open appears in the sidebar when the user comes back to it.
    const elsewhere = path.join(data, 'made elsewhere');
    fs.mkdirSync(elsewhere);
    const record = JSON.parse(fs.readFileSync(path.join(home, '.claude.json')));
    record.projects[elsewhere] = {};
    fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify(record));
    await app.run('window.dispatchEvent(new Event("focus"))');
    const listed = 'document.querySelectorAll("#recent button b")';
    await until(() => app.run(`[...${listed}].some((b) => b.textContent === "made elsewhere")`), 'project of another program', 5000);
    fs.rmSync(elsewhere, { recursive: true });
    await app.run('syncProjects()');
    assert.equal(await app.run(`[...${listed}].some((b) => b.textContent === "made elsewhere")`), false, 'a deleted folder leaves the list');
    console.log('ok a project made in another program appears by itself');

    // New project: a name and Enter make the folder next to the other projects and open it on the choice of agent.
    const box = 'document.getElementById("new-project")';
    const place = fs.realpathSync.native(data);
    await app.run('document.getElementById("new-project-button").click()');
    await until(() => app.run(`${box}.open`), 'new project box');
    await app.type('my project');
    assert.equal(await app.run(`${box}.querySelector("small").textContent`), `New folder: ${path.join(place, 'my project')}`);
    await app.run(`${box}.querySelector("form").requestSubmit()`);
    await until(() => app.run(`/^"my project" already exists there/.test(${box}.querySelector("p").textContent)`), 'a taken name is refused');
    if (process.env.CMUX_SHOT) await app.shot(process.env.CMUX_SHOT);
    await app.run(`${box}.querySelector("input").value = ""`);
    for (const letter of 'arm 4') await app.cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: letter, text: letter });
    await app.cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', text: '\r', windowsVirtualKeyCode: 13 });
    await until(() => app.run('active.name === "arm 4"'), 'new project open');
    assert.equal(await app.run(`${box}.open + "|" + active.cwd + "|" + focusedView().pane.kind`), `false|${path.join(place, 'arm 4')}|choose`);
    assert.ok(fs.existsSync(path.join(data, 'arm 4', '.git')));
    await app.key('4', 0, 52);
    await has('arm 4>');
    console.log('ok a new project gets its folder and opens, and a taken name is refused');

    // The progress tree is hidden until it is asked for, and hiding it gives the window back as it was.
    const tree = 'document.getElementById("tree")';
    const wide = await app.run('stage.offsetWidth');
    assert.equal(await app.run(`${tree}.hidden`), true);
    await app.run('document.getElementById("tree-button").click()');
    assert.equal(await app.run(`${tree}.hidden + " " + document.getElementById("tree-button").getAttribute("aria-pressed") + " " + (stage.offsetWidth < ${wide})`), 'false true true');
    await app.key('P', 10, 80);
    assert.equal(await app.run(`${tree}.hidden + " " + stage.offsetWidth + " " + localStorage.getItem("tree")`), `true ${wide} hidden`);
    await app.key('P', 10, 80);
    await app.key('B', 10, 66);
    assert.equal(await app.run('(() => { const b = document.getElementById("tree-button"); return (b.offsetWidth > 20) + " " + getComputedStyle(b).fontSize; })()'), 'true 0px', 'the folded sidebar keeps the button as an icon');
    await app.key('B', 10, 66);
    await until(() => app.run(`!${tree}.hidden && progress !== null`), 'the first reading of the sessions');

    // Made-up sessions of three open projects. The terminal of "arm 4" stands in for a Codex pane that waits for an answer.
    const [armPane, armCwd, oneCwd] = await app.run('[active.focus, active.cwd, workspaces.find((w) => w.name === "my project").cwd]');
    const [holes, old, quiet, stale, fresh] = 'abcde'.split('').map((c) => `${c.repeat(8)}-1111-4222-8333-444444444444`);
    const made = (now = Date.now()) => [
      { agent: 'claude', id: holes, cwd: oneCwd, title: 'Add the mounting holes', started: now - 600000, time: now - 60000, state: 'working',
        steps: [{ text: 'Measure the plate', state: 'done' }, { text: 'Drill four holes', state: 'doing' }, { text: 'Check the fit', state: 'todo' }] },
      { agent: 'gemini', id: old, cwd: oneCwd.toUpperCase(), title: 'Old plan', started: now - 4 * 86400000, time: now - 3 * 86400000, state: 'done', steps: [{ text: 'Draw it', state: 'done' }, { text: 'Print it', state: 'done' }] },
      { agent: 'codex', id: quiet, cwd: armCwd, title: '', started: now, time: now + 5000, state: '', steps: [] },
      { agent: 'claude', id: stale, cwd: oneCwd, title: 'Stopped halfway', started: now - 900000, time: now - 600000, state: 'working', steps: [] },
    ];
    await app.run(`views.get("${armPane}").pane.kind = "codex"; setStatus(views.get("${armPane}"), { state: "needs", message: "Approval requested" }); showProgress(${JSON.stringify(made())})`);
    const projectRows = () => app.run('[...document.querySelectorAll("#tree-list > li > .row")].map((r) => r.textContent + " " + r.getAttribute("aria-expanded"))');
    const sessionRows = (n) => app.run(`[...document.querySelectorAll("#tree-list > li:nth-child(${n}) .session > .row")].map((r) => [...r.children].map((c) => c.textContent).join("|"))`);
    // The project with the newest session first. A project's count is the sum of its sessions, also of the one whose record spells the folder in capitals.
    assert.deepEqual(await projectRows(), ['arm 4, Needs you, 1 needs you true', 'my project, Working, 3 of 5 true', `${path.basename(data)} false`]);
    assert.equal(await app.run('(() => { const p = document.querySelector("#tree-list > li:nth-child(2) > .row progress"); return p.value + " of " + p.max; })()'), '3 of 5');
    // A session whose pane waits says so. One without steps shows its state only. A record that says "working" for 10 minutes says nothing.
    assert.deepEqual(await sessionRows(1), ['Codex session|now|Needs you']);
    assert.equal(await app.run('(() => { const s = document.querySelector("#tree-list > li .session"); return s.dataset.state + " " + s.querySelectorAll(".fold, progress, .steps").length; })()'), 'needs 0');
    assert.deepEqual(await sessionRows(2), ['Add the mounting holes|1 min ago|Working|1 of 3|', 'Stopped halfway|10 min ago|', 'Old plan|3 days ago|Finished|2 of 2|']);
    const steps = () => app.run('[...document.querySelectorAll(".steps li")].map((li) => li.dataset.state + " " + li.textContent)');
    assert.deepEqual(await steps(), ['done Done: Measure the plate', 'doing In progress: Drill four holes', 'todo Not started: Check the fit']);
    // The steps of a finished session unfold at its arrow, and the keyboard stays on the arrow of the list that was made anew.
    await app.run(`(() => { const b = document.querySelector('[data-key="f:gemini:${old}"]'); b.focus(); b.click(); })()`);
    assert.equal(await app.run('document.activeElement.dataset.key + " " + document.activeElement.getAttribute("aria-expanded")'), `f:gemini:${old} true`);
    assert.deepEqual((await steps()).slice(3), ['done Done: Draw it', 'done Done: Print it']);
    if (process.env.CMUX_SHOT_TREE) await app.shot(process.env.CMUX_SHOT_TREE);
    console.log('ok the progress tree lists projects, their sessions and the steps of each, with what is done');

    // Each filter leaves the sessions in one state, and a second click shows all of them again.
    const filter = async (name) => {
      await app.run(`document.querySelector('.filters [data-filter="${name}"]').click()`);
      return [await projectRows(), await app.run('[...document.querySelectorAll(".session b")].map((b) => b.textContent).join()'), await app.run('[...document.querySelectorAll(".filters button")].map((b) => b.getAttribute("aria-pressed")).join()')];
    };
    assert.deepEqual(await filter('working'), [['my project, Working, 1 of 3 true'], 'Add the mounting holes', 'true,false,false']);
    assert.deepEqual(await filter('needs'), [['arm 4, Needs you, 1 needs you true'], 'Codex session', 'false,true,false']);
    assert.deepEqual(await filter('done'), [['my project, Finished, 2 of 2 true'], 'Old plan', 'false,false,true']);
    assert.equal((await filter('done'))[0].length, 3);
    // The tree follows a pane while its agent runs.
    await app.run(`setStatus(views.get("${armPane}"), { state: "working" })`);
    assert.deepEqual(await sessionRows(1), ['Codex session|now|Working']);
    assert.deepEqual(await filter('needs'), [[], '', 'false,true,false']);
    assert.equal(await app.run('document.querySelector("#tree-list").textContent'), 'No session needs you.');
    await filter('needs');
    console.log('ok the progress tree filters by state and follows a running pane');

    // A click on a session goes to the terminal that runs it.
    await app.run('showWorkspace(workspaces[0])');
    await app.run(`document.querySelector('[data-key="s:codex:${quiet}"]').click()`);
    assert.equal(await app.run('active.name + " " + (active.focus === focusedView().pane.id) + " " + focusedView().pane.kind'), 'arm 4 true codex');
    // A session that no pane runs opens in its project, on the start screen that was there, and the agent is started on that session.
    const resumed = async (id) => (await until(async () => (await app.screen()).replace(/\n/g, '').match(/ARGS (.*) END/), 'the agent started on the session'))[1].includes(`--resume ${id}`);
    // From then on the session belongs to that pane. The stand-in Claude ends at once, so this is read in the same breath as the click.
    const row = `document.querySelector('[data-key="s:claude:${holes}"]')`;
    assert.equal(await app.run(`${row}.title.split("\\n")[1] + ", " + (${row}.click(), ${row}.title.split("\\n")[1])`), 'Open it in a Claude pane, Go to its terminal');
    assert.equal(await app.run('active.name + " " + workspaces.length + " " + Lib.leaves(active.tree).map((p) => p.kind + " " + p.sessionId).join()'), `my project 3 claude ${holes}`);
    assert.equal(await resumed(holes), true);
    // A second pane on one session would be a second agent that writes to it. So a pane whose agent has ended starts it again,
    // and so does a pane that has no terminal yet, as in a project that was not on screen since the app started.
    const sameTerminal = async () => {
      await app.run(`${row}.click()`);
      assert.equal(await app.run('Lib.leaves(active.tree).map((p) => p.kind + " " + p.sessionId).join() + " " + views.has(active.focus)'), `claude ${holes} true`);
      assert.equal(await resumed(holes), true);
    };
    await until(() => app.run(`${row}.title.includes("Open it")`), 'the stand-in agent ended');
    await sameTerminal();
    await until(() => app.run(`${row}.title.includes("Open it")`), 'the stand-in agent ended again');
    await app.run('destroyView(views.get(active.focus))');
    await sameTerminal();
    // A session of a folder that is not open opens that folder as a project.
    await app.run(`showProgress(${JSON.stringify([...made(), { agent: 'claude', id: fresh, cwd: home, title: 'In another folder', started: 0, time: Date.now(), state: 'done', steps: [] }])})`);
    await app.run(`[...document.querySelectorAll("#tree-list > li > .row")].find((r) => r.dataset.key === ${JSON.stringify(`p:${home.toLowerCase()}`)}).click()`); // a finished project is folded
    await app.run(`document.querySelector('[data-key="s:claude:${fresh}"]').click()`);
    assert.equal(await app.run('active.cwd + "|" + workspaces.length + "|" + focusedView().pane.kind + " " + focusedView().pane.sessionId'), `${home}|4|claude ${fresh}`);
    assert.equal(await resumed(fresh), true);
    // Codex and Antigravity each have their own way to go on with a session.
    for (const [agent, how] of [['codex', 'resume'], ['gemini', '--conversation']]) {
      const session = require('crypto').randomUUID();
      await app.run(`openSession(${JSON.stringify({ agent, id: session, cwd: home })})`);
      await until(async () => (await app.screen()).replace(/\s/g, '').includes(`ARGS${how}${session}`), `${agent} started on the session`);
    }
    await app.run('closeWorkspace(active)');
    await app.run(`setStatus(views.get("${armPane}"), { state: null, message: "" }); views.get("${armPane}").pane.kind = "shell"`);
    await app.run('document.getElementById("hide-tree").click()');
    assert.equal(await app.run(`${tree}.hidden + " " + document.getElementById("tree-button").getAttribute("aria-pressed") + " " + localStorage.getItem("tree")`), 'true false hidden');
    console.log('ok a click on a session goes to its terminal, or opens the session in a pane of its project');

    // The whole way, with two agents at work in two projects at once: each writes its own record, the main process reads it, and the tree follows.
    const write = (file, ...lines) => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.appendFileSync(file, lines.map((line) => JSON.stringify(line) + '\n').join(''));
    };
    const [mount, bracket] = ['f', '9'].map((c) => `${c.repeat(8)}-1111-4222-8333-444444444444`);
    const claudeRecord = path.join(home, '.claude', 'projects', project.replace(/[^a-zA-Z0-9]/g, '-'), `${mount}.jsonl`);
    const plan = (input) => ({ type: 'assistant', message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'mcp__ccd_turn__update_plan', input }] } });
    write(claudeRecord, { type: 'user', cwd: project, message: { content: 'Mount the camera' } }, { type: 'ai-title', aiTitle: 'Mount the camera' },
      plan({ items: [{ content: 'Measure', status: 'in_progress' }, { content: 'Drill', status: 'pending' }, { content: 'Fit', status: 'pending' }] }));
    const { DatabaseSync } = require('node:sqlite');
    const summaries = new DatabaseSync(path.join(home, '.gemini', 'antigravity', 'conversation_summaries.db'));
    summaries.exec('CREATE TABLE conversation_summaries (conversation_id TEXT, title TEXT, preview TEXT, last_modified_time datetime, workspace_uris TEXT, status TEXT, nesting_depth INTEGER, app_data_dir TEXT)');
    summaries.prepare("INSERT INTO conversation_summaries VALUES (?, 'Model the bracket', '', ?, ?, '', 0, 'antigravity')").run(bracket, new Date().toISOString(), JSON.stringify([pathToFileURL(data).href]));
    summaries.close();
    const transcript = path.join(home, '.gemini', 'antigravity', 'brain', bracket, '.system_generated', 'logs', 'transcript.jsonl');
    const stepsOf = (...status) => ({ type: 'PLANNER_RESPONSE', status: 'DONE', tool_calls: [{ name: 'update_steps', args: { steps: JSON.stringify(status.map((s, i) => ({ title: `Step ${i + 1}`, status: s }))) } }] });
    write(transcript, { type: 'USER_INPUT', status: 'DONE' }, stepsOf('in_progress', 'pending'));
    await app.run('document.getElementById("tree-button").click()');
    const rowOf = (key) => app.run(`[...document.querySelectorAll('#tree [data-key]')].find((row) => row.dataset.key === ${JSON.stringify(key)})?.textContent || ''`);
    const shows = (key, ...words) => until(async () => { const text = await rowOf(key); return words.every((word) => text.includes(word)); }, `${key} shows ${words.join(', ')}`);
    await shows(`s:claude:${mount}`, 'Mount the camera', 'Working', '0 of 3');
    await shows(`s:gemini:${bracket}`, 'Model the bracket', 'Working', '0 of 2');
    // Both agents write in the same moment, each in its own project. Both sessions and both projects move.
    write(claudeRecord, plan({ advance: true }));
    write(transcript, stepsOf('done', 'in_progress'));
    await shows(`s:claude:${mount}`, 'Working', '1 of 3');
    await shows(`s:gemini:${bracket}`, 'Working', '1 of 2');
    await shows(`p:${project.toLowerCase()}`, '1 of 3');
    await shows(`p:${data.toLowerCase()}`, '1 of 2');
    assert.deepEqual(await app.run(`[...document.querySelector('[data-key="s:claude:${mount}"]').parentNode.querySelectorAll(".steps li")].map((li) => li.dataset.state + " " + li.textContent)`),
      ['done Done: Measure', 'doing In progress: Drill', 'todo Not started: Fit']);
    // One finishes its turn while the other asks a question.
    write(claudeRecord, { type: 'assistant', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Two holes are left.' }] } });
    write(transcript, { type: 'PLANNER_RESPONSE', status: 'DONE', tool_calls: [{ name: 'ask_question', args: {} }] });
    await shows(`s:claude:${mount}`, 'Finished', '1 of 3');
    await shows(`s:gemini:${bracket}`, 'Needs you');
    await shows(`p:${data.toLowerCase()}`, '1 needs you');
    if (process.env.CMUX_SHOT_TREE) await app.shot(process.env.CMUX_SHOT_TREE.replace(/\.png$/, '-live.png'));
    await app.run('document.getElementById("hide-tree").click()');
    console.log('ok the tree follows the records of two agents that work in two projects at once');
    assert.deepEqual(app.errors, []);
    await app.close();

    // The real recognizer, when its model is on this computer: a sentence said by the Windows voice comes out as its words.
    if (!['whisper-small.en', 'moonshine-base-ONNX'].every((model) => fs.existsSync(path.join(os.homedir(), '.cmux-win', 'speech', 'onnx-community', model)))) console.log('SKIPPED the real speech check: the models are not downloaded');
    else {
      // Three seconds of silence first, because on a busy computer the microphone opens late and the first word would be lost.
      const said = path.join(data, 'said.wav');
      execFileSync('powershell', ['-NoProfile', '-Command', `Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; $s.SetOutputToWaveFile('${said}', (New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(48000, 'Sixteen', 'Mono'))); $b = New-Object System.Speech.Synthesis.PromptBuilder; $b.AppendBreak([TimeSpan]::FromMilliseconds(3000)); $b.AppendText('Add four mounting holes to the base plate.'); $b.AppendBreak([TimeSpan]::FromMilliseconds(1500)); $s.Speak($b); $s.Dispose()`]);
      const quiet = path.join(data, 'speech-test');
      fs.mkdirSync(quiet);
      fs.writeFileSync(path.join(quiet, 'state.json'), JSON.stringify({ active: 0, workspaces: [{ name: 'said', cwd: quiet, tree: { id: 's1', kind: 'shell' }, focus: 's1' }] }));
      // The real home folder, where the model is. The stand-in recognizer is off.
      app = await start(quiet, process.env, true, ['--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${said}%noloop`]);
      await until(async () => /PS [\s\S]*>/.test(await app.screen()), 'prompt');
      await app.key('M', 10, 77);
      // Drafts of the sentence come first, from the fast model. The whole sentence follows.
      const seen = new Set();
      await until(async () => {
        const words = await app.run('focusedView().box?.querySelector("textarea").value');
        if (words) seen.add(words);
        return /^Add (four|4) mounting holes to the base plate\.$/i.test(words);
      }, 'the sentence written by the recognizer', 90000);
      assert.ok(seen.size > 1, `words appear before the sentence ends: ${[...seen].join(' / ')}`);
      assert.deepEqual(app.errors, []);
      await app.close();
      console.log(`ok the real recognizers write a spoken sentence into the Speak box, in ${seen.size} steps`);
    }
    console.log('PASS');
  } catch (err) {
    console.error(err, app.errors, app.log());
    try { console.error(await app.screen()); } catch {}
    await app.close().catch(() => {});
    process.exitCode = 1;
  }
  fs.rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
})();
