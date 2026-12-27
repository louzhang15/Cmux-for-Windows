const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { agentModels, codexModels, parseAgy } = require('../agentModels');

test('model lists for the picker', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cmux-agent-models-'));
  assert.deepEqual(codexModels(home), []);
  fs.mkdirSync(path.join(home, '.codex'));
  fs.writeFileSync(path.join(home, '.codex', 'models_cache.json'), JSON.stringify({ models: [
    { slug: 'b', display_name: 'B', visibility: 'list', priority: 2 },
    { slug: 'hidden', display_name: 'H', visibility: 'hide', priority: 0 },
    { slug: 'a', display_name: 'A', visibility: 'list', priority: 1 },
  ] }));
  assert.deepEqual(agentModels('codex', home), [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }]);
  assert.deepEqual(parseAgy('Fetching available models...\r\ngemini-x-high\tGemini X (High)\r\nARGS models END\r\n'), [{ id: 'gemini-x-high', name: 'Gemini X (High)' }]);
  assert.equal(agentModels('claude', home)[0].id, 'fable');
  assert.deepEqual(agentModels('shell', home), []);
  fs.rmSync(home, { recursive: true, force: true });
});
