const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { projectCopies, uncommitted, addCopy, mergeCopy, removeCopy } = require('../copies');
const { createProject, knownProjects, projectOf } = require('../projects');

// A project with one commit, and a home folder of its own for the copies.
function setup(t, name = 'my game') {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cmux-win-copies-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  const [home, cwd] = [path.join(root, 'home'), path.join(root, name)];
  fs.mkdirSync(home);
  fs.mkdirSync(cwd);
  const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
  const write = (dir, file, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  };
  git(cwd, 'init', '-q', '-b', 'main');
  git(cwd, 'config', 'user.name', 'Test');
  git(cwd, 'config', 'user.email', 'test@example.com');
  git(cwd, 'config', 'core.autocrlf', 'false');
  write(cwd, 'page.html', 'one\ntwo\nthree\n');
  write(cwd, 'app/server.js', 'old\n');
  write(cwd, '.gitignore', 'node_modules\n');
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-q', '-m', 'first');
  const read = (dir, file) => fs.readFileSync(path.join(dir, file), 'utf8');
  return { root, home, cwd, git, write, read };
}

test('two agents work in copies of one project, and both bring their work back', async (t) => {
  const { home, cwd, git, write, read } = setup(t);
  assert.deepEqual(await projectCopies(cwd, home), { ready: true, branch: 'main', copies: [] });
  const front = await addCopy(cwd, 'Front end!', home);
  const back = await addCopy(cwd, 'back end', home);
  assert.deepEqual([front.name, back.name], ['front-end', 'back-end']);
  assert.ok(front.dir.startsWith(path.join(home, '.cmux-win', 'worktrees', 'my game-')));
  assert.equal((await addCopy(cwd, 'front end', home)).name, 'front-end-2', 'a taken name gets a number');

  // One agent commits its work and the other does not. Both kinds count, and the project folder has none of it.
  write(front.dir, 'page.html', 'ONE\ntwo\nthree\n');
  write(front.dir, 'new café.css', 'x\n');
  write(back.dir, 'app/server.js', 'new\n');
  git(back.dir, 'commit', '-qam', 'server');
  const { copies } = await projectCopies(cwd, home);
  const seen = Object.fromEntries(copies.map((c) => [c.name, `${c.branch} ${c.commits} ${c.files.map((f) => `${f.how} ${f.name}`).join(', ')}`]));
  assert.deepEqual(seen, { 'front-end': 'front-end 0 changed page.html, new new café.css', 'back-end': 'back-end 1 changed app/server.js', 'front-end-2': 'front-end-2 0 ' });
  assert.equal(await uncommitted(cwd), 0);

  // The project folder has uncommitted work of its own in another file, which stays.
  write(cwd, 'notes.txt', 'mine\n');
  assert.deepEqual(await mergeCopy(cwd, front.dir, home), { merged: 2 });
  assert.deepEqual(await mergeCopy(cwd, back.dir, home), { merged: 1 });
  assert.deepEqual([read(cwd, 'page.html'), read(cwd, 'app/server.js'), read(cwd, 'notes.txt')], ['ONE\ntwo\nthree\n', 'new\n', 'mine\n']);
  assert.deepEqual((await projectCopies(cwd, home)).copies.map((c) => c.commits + c.files.length), [0, 0, 0], 'nothing is left to bring back');
  // The same copy goes on and brings back more.
  write(front.dir, 'page.html', 'ONE\nTWO\nthree\n');
  assert.deepEqual(await mergeCopy(cwd, front.dir, home), { merged: 1 });
  assert.equal(read(cwd, 'page.html'), 'ONE\nTWO\nthree\n');
});

test('a conflict or uncommitted work in the project stops a merge before it changes a file', async (t) => {
  const { home, cwd, git, write, read } = setup(t);
  const copy = await addCopy(cwd, 'colors', home);
  write(copy.dir, 'page.html', 'red\ntwo\nthree\n');
  write(cwd, 'page.html', 'blue\ntwo\nthree\n');
  assert.deepEqual(await mergeCopy(cwd, copy.dir, home), { blocked: ['page.html'] });
  assert.equal(read(cwd, 'page.html'), 'blue\ntwo\nthree\n');
  git(cwd, 'commit', '-qam', 'blue');
  assert.deepEqual(await mergeCopy(cwd, copy.dir, home), { conflicts: ['page.html'] });
  assert.equal(read(cwd, 'page.html') + git(cwd, 'status', '--porcelain'), 'blue\ntwo\nthree\n');
  // The agent joins the two versions in its copy. Until it has finished, nothing is taken over.
  assert.throws(() => git(copy.dir, 'merge', '-q', 'main'));
  await assert.rejects(mergeCopy(cwd, copy.dir, home), /still joining/);
  write(copy.dir, 'page.html', 'purple\ntwo\nthree\n');
  git(copy.dir, 'add', '-A');
  assert.deepEqual(await mergeCopy(cwd, copy.dir, home), { merged: 1 });
  assert.equal(read(cwd, 'page.html'), 'purple\ntwo\nthree\n');
  // A merge the user has not finished in the project folder is left as it is.
  git(cwd, 'checkout', '-q', '-b', 'other', 'HEAD~2');
  write(cwd, 'page.html', 'green\ntwo\nthree\n');
  git(cwd, 'commit', '-qam', 'green');
  assert.throws(() => git(cwd, 'merge', '-q', 'main'));
  await assert.rejects(mergeCopy(cwd, copy.dir, home), /merge is not finished/);
  assert.match(git(cwd, 'status', '--porcelain'), /^UU page.html/);
});

test('a copy with work is deleted only when asked twice, and a link in it does not delete what it points to', async (t) => {
  const { root, home, cwd, git, write, read } = setup(t);
  const copy = await addCopy(cwd, 'try out', home);
  write(root, 'shared/keep.txt', 'keep');
  fs.symlinkSync(path.join(root, 'shared'), path.join(copy.dir, 'node_modules'), 'junction');
  write(copy.dir, 'new.txt', 'work');
  await assert.rejects(removeCopy(cwd, copy.dir, false, home), /has work that is not in the project/);
  assert.equal(read(copy.dir, 'new.txt'), 'work');
  await removeCopy(cwd, copy.dir, true, home);
  assert.equal(fs.existsSync(copy.dir), false);
  assert.equal(git(cwd, 'branch', '--format=%(refname:short)'), 'main');
  assert.equal(git(cwd, 'worktree', 'list', '--porcelain').match(/^worktree /gm).length, 1);
  assert.equal(read(root, 'shared/keep.txt'), 'keep');
  assert.deepEqual(fs.readdirSync(path.dirname(copy.dir)), []);
  // Only a copy that this app made can be named. The project itself and the user's own worktrees cannot.
  git(cwd, 'worktree', 'add', '-q', '-b', 'own', path.join(root, 'own'));
  for (const dir of [cwd, path.join(root, 'own'), root]) await assert.rejects(removeCopy(cwd, dir, true, home), /This copy is gone/);
  assert.ok(fs.existsSync(path.join(root, 'own', 'page.html')));
});

test('a copy belongs to its project, also for a project inside a repository', async (t) => {
  const { root, home, cwd, git } = setup(t);
  const inner = path.join(cwd, 'app');
  const copy = await addCopy(inner, 'api', home);
  assert.equal(copy.cwd, path.join(copy.dir, 'app'));
  assert.deepEqual(projectOf(copy.cwd, home), { cwd: inner, copy: 'api' });
  assert.deepEqual(projectOf(copy.dir, home), { cwd, copy: 'api' });
  assert.deepEqual(projectOf(inner, home), { cwd: inner });
  const claudes = path.join(cwd, '.claude', 'worktrees', 'fix');
  git(cwd, 'worktree', 'add', '-q', '-b', 'fix', claudes);
  assert.deepEqual(projectOf(claudes, home), { cwd, copy: 'fix' });
  git(cwd, 'worktree', 'add', '-q', '-b', 'own', path.join(root, 'own'));
  assert.deepEqual(projectOf(path.join(root, 'own'), home), { cwd: path.join(root, 'own') }, "the user's own worktree is a project of its own");
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ projects: { [copy.dir]: {}, [claudes]: {} } }));
  assert.deepEqual(knownProjects({ home, localAppData: path.join(root, 'local'), appData: root }), [cwd]);
});

test('a folder without a commit has no copies, and a new project can have them at once', async (t) => {
  const { root, home } = setup(t);
  const plain = path.join(root, 'plain');
  fs.mkdirSync(plain);
  const none = { ready: false, branch: '', copies: [] };
  assert.deepEqual(await projectCopies(plain, home), none);
  execFileSync('git', ['init', '-q', plain]);
  assert.deepEqual(await projectCopies(plain, home), none);
  assert.deepEqual(await projectCopies(path.join(root, 'gone'), home), none);
  // Git takes the name from the environment here, so the test does not depend on the computer's own settings.
  const who = { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com' };
  Object.assign(process.env, who);
  t.after(() => Object.keys(who).forEach((key) => delete process.env[key]));
  const made = await createProject(root, 'fresh');
  assert.equal((await projectCopies(made, home)).ready, true);
  assert.equal((await addCopy(made, '!!', home)).name, 'copy');
});
