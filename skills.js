// Gives Codex and Antigravity the skills saved in Claude. Both read ~/.agents/skills,
// so each Claude skill gets a link there. Links follow later edits, and nothing is copied.
const fs = require('fs');
const path = require('path');

// Anthropic's skills that only drive Claude's own apps, connectors and widgets.
const CLAUDE_ONLY = new Set([
  'android-widget-builder', 'built-in-browser', 'chrome-browser', 'computer-use', 'consolidate-memory', 'deep-research',
  'docs', 'explain-usage', 'google-workspace', 'import-memory', 'iphone-widget-builder', 'morning', 'setup-claude',
]);

const isFolder = (dir) => !!fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory();
const list = (dir) => (isFolder(dir) ? fs.readdirSync(dir).map((name) => path.join(dir, name)) : []);
const isSkill = (dir) => fs.existsSync(path.join(dir, 'SKILL.md'));
const inside = (root, dir) => !path.relative(root, dir).startsWith('..') && !path.isAbsolute(path.relative(root, dir));
const readJson = (file) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {});

function pluginSkills(root) {
  const extra = [readJson(path.join(root, '.claude-plugin', 'plugin.json')).skills || []].flat();
  return ['skills', ...extra].map((p) => path.join(root, p)).flatMap((dir) => (isSkill(dir) ? [dir] : list(dir)));
}

// Skill name -> folder. The first source wins, so a skill the user wrote beats a plugin's.
function claudeSkills({ home, localAppData }) {
  const claude = path.join(home, '.claude');
  const enabled = readJson(path.join(claude, 'settings.json')).enabledPlugins || {};
  const installed = readJson(path.join(claude, 'plugins', 'installed_plugins.json')).plugins || {};
  const folders = [
    ...list(path.join(claude, 'skills')),
    ...list(path.join(claude, 'skills', 'synced')).flatMap(list),
    // Plugins from the claude.ai account, kept by the desktop app in <data>/rpm/<account>/<organization>.
    ...list(path.join(localAppData, 'Claude-Data'))
      .flatMap((data) => list(path.join(data, 'rpm')).flatMap(list).flatMap(list))
      .filter((dir) => path.basename(dir).startsWith('plugin_'))
      .flatMap(pluginSkills),
    ...Object.entries(installed)
      .filter(([name]) => enabled[name])
      .flatMap(([, copies]) => copies.flatMap((copy) => pluginSkills(copy.installPath))),
  ];
  const skills = new Map();
  for (const dir of folders) {
    const name = path.basename(dir);
    if (isSkill(dir) && !CLAUDE_ONLY.has(name) && !skills.has(name)) skills.set(name, dir);
  }
  return skills;
}

// What a skill says about itself: the description at the top of its SKILL.md.
function describe(text) {
  const lines = (/^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] || '').split(/\r?\n/);
  const at = lines.findIndex((line) => line.startsWith('description:'));
  if (at < 0) return '';
  const first = lines[at].slice('description:'.length).trim();
  const parts = /^[>|][+-]?$/.test(first) ? [] : [first]; // ">" and "|" only say that the text follows on the next lines
  for (let i = at + 1; i < lines.length && /^\s+\S/.test(lines[i]); i++) parts.push(lines[i].trim());
  return parts.join(' ').replace(/^(['"])(.*)\1$/, '$2').trim();
}

// The skills that all three agents get, by name, for the Skills panel.
function listSkills(where) {
  return [...claudeSkills(where)]
    .map(([name, dir]) => ({ name, description: describe(fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8')) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function shareSkills(where) {
  const wanted = claudeSkills(where);
  const shared = path.join(where.home, '.agents', 'skills');
  fs.mkdirSync(shared, { recursive: true });
  const same = (a, b) => path.relative(a, b) === '';
  const ours = [path.join(where.home, '.claude'), path.join(where.localAppData, 'Claude-Data')];
  for (const link of list(shared)) {
    // Only links into Claude's folders are replaced. Real folders and other links belong to the user.
    if (!fs.lstatSync(link).isSymbolicLink()) continue;
    const target = path.resolve(fs.readlinkSync(link));
    const mine = ours.some((root) => inside(root, target));
    const current = wanted.get(path.basename(link));
    if (mine && !(current && same(current, target))) fs.unlinkSync(link);
  }
  const taken = new Set(fs.readdirSync(shared));
  // A junction needs no administrator rights, unlike a symbolic link.
  for (const [name, dir] of wanted) if (!taken.has(name)) fs.symlinkSync(dir, path.join(shared, name), 'junction');
  return wanted.size;
}

module.exports = { claudeSkills, shareSkills, listSkills, describe, inside, isFolder, list, readJson };
