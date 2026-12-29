const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { listWorks, readModel, madeWork } = require('../models');

test('models and artifacts are listed newest first, and only model files are read', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cmux-models-'));
  fs.mkdirSync(path.join(root, 'cad', 'node_modules'), { recursive: true });
  const put = (name, age) => {
    const file = path.join(root, name);
    fs.writeFileSync(file, 'solid x\nendsolid x\n');
    const t = new Date(Date.now() - age * 1000);
    fs.utimesSync(file, t, t);
    return file;
  };
  put('old.STL', 60);
  const part = put(path.join('cad', 'part.step'), 5);
  put(path.join('cad', 'node_modules', 'hidden.stl'), 1);
  put('notes.txt', 1);
  put('page.html', 30);
  // Made outside the project folder, and published on claude.ai.
  const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'cmux-models-'));
  const chart = path.join(elsewhere, 'chart.svg');
  fs.writeFileSync(chart, '<svg/>');
  const online = 'https://claude.ai/code/artifact/12ab34cd-0000';
  const made = [{ file: chart, at: 2, by: 'p1' }, { file: online, title: 'Trip plan', at: 1, by: 'p2' }, { file: path.join(root, 'gone.html'), at: 0 }];
  const { files, picked } = await listWorks(root, made, './page.html');
  assert.deepEqual(files.map((f) => `${f.kind} ${f.name} ${f.by || ''}`), ['page chart.svg p1', `model ${path.join('cad', 'part.step')} `, 'page page.html ', 'model old.STL ', 'page Trip plan p2']);
  assert.equal(picked.file, path.join(root, 'page.html'));
  assert.equal((await listWorks(root, [], 'gone.html')).picked, undefined);
  assert.equal((await listWorks(root, [], 'https://example.com/artifact/1')).files.length, 3, 'only claude.ai is shown by its address');
  assert.equal(readModel(part).data.toString(), 'solid x\nendsolid x\n');
  assert.throws(() => readModel(path.join(root, 'notes.txt')), /Not a 3D model/);
  for (const dir of [root, elsewhere]) fs.rmSync(dir, { recursive: true, force: true });
});

test('what Claude made is read from its tool calls', () => {
  const made = (tool_name, tool_input, tool_response, hook_event_name = 'PostToolUse') => madeWork({ hook_event_name, tool_name, tool_input, tool_response })?.file;
  const online = 'https://claude.ai/code/artifact/12ab34cd-0000';
  assert.equal(made('Write', { file_path: 'C:\\w\\a.html' }), 'C:\\w\\a.html');
  assert.equal(made('Write', { file_path: 'C:\\w\\a.html' }, '', 'PreToolUse'), undefined);
  assert.equal(made('Write', { file_path: 'C:\\w\\notes.md' }, { content: online }), undefined, 'a text that names an artifact is none');
  assert.equal(made('Read', { file_path: 'C:\\w\\a.html' }), undefined);
  assert.equal(made('mcp__claude-artifacts__publish_files', { files: [{ as: 'a.css', path: 'C:\\w\\a.css' }, { as: 'index.html', path: 'C:\\w\\i.html' }] }), 'C:\\w\\i.html');
  assert.equal(made('mcp__claude-artifacts__publish_version', { content: '<p>' }, [{ type: 'text', text: JSON.stringify({ url: online }) }]), online);
  assert.equal(made('mcp__claude-artifacts__list_artifacts', {}, [{ text: online }]), undefined);
  assert.equal(made('Bash', undefined), undefined);
});
