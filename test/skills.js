const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { shareSkills, listSkills, describe } = require('../skills');

test('Claude skills are linked for the other agents', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cmux-win-skills-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const where = { home: path.join(root, 'home'), localAppData: path.join(root, 'local') };
  const claude = path.join(where.home, '.claude');
  const shared = path.join(where.home, '.agents', 'skills');
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };
  const skill = (dir, text = 'x') => write(path.join(dir, 'SKILL.md'), text);
  const read = (name) => fs.readFileSync(path.join(shared, name, 'SKILL.md'), 'utf8');

  skill(path.join(claude, 'skills', 'mine'), 'v1');
  skill(path.join(claude, 'skills', 'both'), 'user');
  write(path.join(claude, 'skills', 'synced', '.marker'), '');
  skill(path.join(claude, 'skills', 'synced', 'account', 'pdf'));
  skill(path.join(claude, 'skills', 'synced', 'account', 'computer-use'));
  skill(path.join(where.localAppData, 'Claude-Data', 'data', 'rpm', 'a', 'b', 'plugin_1', 'skills', 'resume'));
  const on = path.join(claude, 'plugins', 'cache', 'on');
  const off = path.join(claude, 'plugins', 'cache', 'off');
  skill(path.join(on, 'skills', 'both'), 'plugin');
  skill(path.join(on, 'other', 'named'));
  write(path.join(on, '.claude-plugin', 'plugin.json'), '{"skills":["./other/named"]}');
  skill(path.join(off, 'skills', 'disabled'));
  write(path.join(claude, 'settings.json'), '{"enabledPlugins":{"on@m":true,"off@m":false}}');
  write(path.join(claude, 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: { 'on@m': [{ installPath: on }], 'off@m': [{ installPath: off }] } }));
  // These two belong to the user.
  skill(path.join(shared, 'own'), 'own');
  skill(path.join(root, 'elsewhere'), 'elsewhere');
  fs.symlinkSync(path.join(root, 'elsewhere'), path.join(shared, 'linked'), 'junction');

  shareSkills(where);
  assert.deepEqual(fs.readdirSync(shared).sort(), ['both', 'linked', 'mine', 'named', 'own', 'pdf', 'resume']);
  assert.equal(read('both'), 'user');

  skill(path.join(claude, 'skills', 'mine'), 'v2');
  assert.equal(read('mine'), 'v2');

  // Turning a plugin off removes its link and leaves the skill itself alone.
  write(path.join(claude, 'settings.json'), '{}');
  shareSkills(where);
  assert.deepEqual(fs.readdirSync(shared).sort(), ['both', 'linked', 'mine', 'own', 'pdf', 'resume']);
  assert.ok(fs.existsSync(path.join(on, 'other', 'named', 'SKILL.md')));
  assert.equal(read('own') + read('linked'), 'ownelsewhere');
});

test('a skill is listed with what it says about itself', (t) => {
  assert.equal(describe('---\nname: a\ndescription: Does one thing.\n---\nbody'), 'Does one thing.');
  assert.equal(describe('---\r\nname: a\r\ndescription: "Quoted: text"\r\n---'), 'Quoted: text');
  assert.equal(describe('---\ndescription: >\n  First line\n  second line\nname: a\n---'), 'First line second line');
  assert.equal(describe('---\ndescription: Starts here\n  and goes on\n---'), 'Starts here and goes on');
  assert.equal(describe('no description at the top'), '');

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cmux-win-skills-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const where = { home: path.join(root, 'home'), localAppData: path.join(root, 'local') };
  for (const [name, text] of [['zeta', '---\ndescription: Last.\n---'], ['alpha', 'x'], ['docs', '---\ndescription: Only for Claude.\n---']]) {
    fs.mkdirSync(path.join(where.home, '.claude', 'skills', name), { recursive: true });
    fs.writeFileSync(path.join(where.home, '.claude', 'skills', name, 'SKILL.md'), text);
  }
  assert.deepEqual(listSkills(where), [{ name: 'alpha', description: '' }, { name: 'zeta', description: 'Last.' }]);
});
