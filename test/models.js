const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { listModels, readModel, changedAt } = require('../models');

test('model files are listed newest first, and only model files are read', async () => {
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
  assert.deepEqual((await listModels(root)).map((m) => m.name), [path.join('cad', 'part.step'), 'old.STL']);
  assert.equal(readModel(part).data.toString(), 'solid x\nendsolid x\n');
  assert.ok(changedAt(part) > 0);
  assert.throws(() => readModel(path.join(root, 'notes.txt')), /Not a 3D model/);
  assert.equal(changedAt(path.join(root, 'missing.stl')), 0);
  fs.rmSync(root, { recursive: true, force: true });
});
