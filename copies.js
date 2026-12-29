// Copies of a project, so that several agents can work on it at once without writing over each other.
// A copy is a git worktree: the project's files in a folder of their own, on a branch of their own.
const { execFile } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { copiesFolder, inside } = require('./projects');

// Runs git and gives what it printed. The background reads must not take the lock that an agent's own git command needs.
const git = (cwd, ...args) =>
  new Promise((resolve, reject) => {
    const env = { ...process.env, LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' };
    execFile('git', ['-C', cwd, '-c', 'core.quotepath=off', '-c', 'core.longpaths=true', ...args], { env, windowsHide: true, timeout: 600000, maxBuffer: 1 << 26 }, (err, out, said) => {
      if (!err) return resolve(out.trimEnd());
      const message = err.code === 'ENOENT' ? 'Git is not installed, or the folder is gone.' : said.trim() || out.trim() || err.message;
      reject(Object.assign(new Error(message), { code: err.code, out, said }));
    });
  });
const lines = (text) => text.split('\n').filter(Boolean);
const same = (a, b) => path.relative(a, b) === ''; // Windows folders differ only by more than their case

// The files in which a copy differs from the commit it shares with the project, whether its agent has committed them or not.
const HOW = { A: 'new', D: 'deleted' };
async function changes(dir, head) {
  const base = await git(dir, 'merge-base', 'HEAD', head).catch(() => head);
  const [tracked, added, commits] = await Promise.all([
    git(dir, 'diff', '--name-status', '--no-renames', base),
    git(dir, 'ls-files', '--others', '--exclude-standard'),
    git(dir, 'rev-list', '--count', `${head}..HEAD`),
  ]);
  const files = [
    ...lines(tracked).map((line) => ({ name: line.slice(line.indexOf('\t') + 1), how: HOW[line[0]] || 'changed' })),
    ...lines(added).map((name) => ({ name, how: 'new' })),
  ];
  return { commits: Number(commits), files };
}

// {ready, branch, copies: [{dir, name, branch, commits, files}]} for a project folder.
// ready is false without a git repository that has a commit, because a copy starts from one.
async function projectCopies(cwd, home) {
  let list;
  let top;
  try {
    [list, top] = await Promise.all([git(cwd, 'worktree', 'list', '--porcelain'), git(cwd, 'rev-parse', '--show-toplevel', 'HEAD')]);
  } catch {
    return { ready: false, branch: '', copies: [] };
  }
  const [root, head] = lines(top);
  const trees = list.split(/\n\n/).map((block) => ({
    dir: path.normalize(/^worktree (.*)$/m.exec(block)?.[1] || ''),
    branch: /^branch refs\/heads\/(.*)$/m.exec(block)?.[1] || '',
  }));
  const copies = trees.filter(({ dir }) => inside(copiesFolder(home), dir) && !same(dir, root) && fs.existsSync(path.join(dir, '.git')));
  return {
    ready: true,
    branch: trees.find(({ dir }) => same(dir, root))?.branch || '',
    copies: await Promise.all(copies.map(async (copy) => ({
      ...copy,
      name: path.basename(copy.dir),
      // A copy whose agent is in the middle of a git command can fail to answer. The next reading has it again.
      ...(await changes(copy.dir, head).catch(() => ({ commits: 0, files: [], unread: true }))),
    }))),
  };
}

// How many files of the project folder are not committed, which a new copy therefore does not have.
const uncommitted = async (cwd) => lines(await git(cwd, 'status', '--porcelain')).length;

// "Front end!" becomes "front-end", for a folder and a branch.
const slug = (name) => name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').slice(0, 40).replace(/^-+|-+$/g, '') || 'copy';

async function addCopy(cwd, name, home) {
  const [root, prefix = ''] = (await git(cwd, 'rev-parse', '--show-toplevel', '--show-prefix')).split('\n');
  // Two projects can have one name, so the folder also carries a few letters made from the project's place.
  const place = `${path.basename(root)}-${crypto.createHash('sha1').update(root.toLowerCase()).digest('hex').slice(0, 6)}`;
  const taken = (branch, dir) => fs.existsSync(dir) || git(cwd, 'show-ref', '--verify', '--quiet', `refs/heads/${branch}`).then(() => true, () => false);
  for (let n = 1; ; n++) {
    const branch = n === 1 ? slug(name) : `${slug(name)}-${n}`;
    const dir = path.join(copiesFolder(home), place, branch);
    if (await taken(branch, dir)) continue;
    await git(cwd, 'worktree', 'add', '-b', branch, dir, 'HEAD');
    // A project that is a folder inside a repository continues in the same folder of the copy.
    const inner = path.join(dir, prefix.replace(/\/$/, ''));
    return { dir, name: branch, cwd: fs.existsSync(inner) ? inner : dir };
  }
}

// The copy at `dir`, which the window names. Only a folder that this app made for this project counts.
async function find(cwd, dir, home) {
  const { copies } = await projectCopies(cwd, home);
  const copy = copies.find((c) => same(c.dir, dir));
  if (!copy) throw new Error('This copy is gone.');
  if (copy.unread) throw new Error('The agent is using git in this copy right now. Try again in a moment.');
  return copy;
}

// Brings a copy's work into the project folder: {merged: number of files}, or why not, with nothing changed there:
// {conflicts: files that both sides changed} or {blocked: files with uncommitted changes in the project folder}.
async function mergeCopy(cwd, dir, home) {
  const { name, branch, files } = await find(cwd, dir, home);
  if (!(await git(cwd, 'branch', '--show-current'))) throw new Error('The project folder is on no branch, for example because a rebase is not finished. Finish that first.');
  if (await git(cwd, 'rev-parse', '-q', '--verify', 'MERGE_HEAD').catch(() => '')) throw new Error('A merge is not finished in the project folder. Finish that first.');
  if (await git(dir, 'diff', '--name-only', '--diff-filter=U')) throw new Error('The agent is still joining the two versions in this copy. Try again when it has finished.');
  if (await git(dir, 'status', '--porcelain')) {
    await git(dir, 'add', '-A');
    await git(dir, 'commit', '-q', '-m', name);
  }
  // Tried without touching any file first, so a conflict never lands in the project folder.
  try {
    await git(cwd, 'merge-tree', '--write-tree', '--name-only', '--no-messages', 'HEAD', branch);
  } catch (err) {
    if (err.code !== 1) throw err;
    return { conflicts: lines(err.out).slice(1) };
  }
  try {
    await git(cwd, 'merge', '-q', '--ff', '--no-edit', '-m', `Merge ${name}`, branch);
  } catch (err) {
    // Git names the files whose uncommitted changes it would have to overwrite, and stops before it touches one.
    const blocked = [...err.said.matchAll(/^\t(.+)$/gm)].map((m) => m[1].trim());
    if (blocked.length) return { blocked };
    await git(cwd, 'merge', '--abort').catch(() => {}); // stopped halfway, for example by a hook of the project
    throw err;
  }
  return { merged: files.length };
}

// Deletes a copy and its branch. Work that is not in the project goes only with `force`.
async function removeCopy(cwd, dir, force, home) {
  const copy = await find(cwd, dir, home);
  if (!force && (copy.commits || copy.files.length)) throw new Error(`${copy.name} has work that is not in the project.`);
  // Windows refuses to rename a folder that a program is still in, so a copy is either gone as a whole or untouched.
  const gone = `${copy.dir}.deleted-${Date.now()}`;
  for (let tries = 20; ; tries--) {
    try {
      fs.renameSync(copy.dir, gone);
      break;
    } catch {
      if (!tries) throw new Error('A program still uses this copy, such as an editor or a terminal. Close it and try again.');
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  await git(cwd, 'worktree', 'remove', '--force', copy.dir);
  await git(cwd, 'branch', '-q', '-D', copy.branch).catch(() => {}); // the agent may have changed or deleted its branch
  await fs.promises.rm(gone, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
}

module.exports = { projectCopies, uncommitted, addCopy, mergeCopy, removeCopy };
