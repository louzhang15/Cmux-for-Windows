const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { agentModels, codexModels, parseAgy, defaultModel } = require('../agentModels');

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
  // A pane that names no model starts on the user's choice, or on the agent's newest model once that choice is gone.
  assert.equal(defaultModel('claude', agentModels('claude', home)).name, 'Opus 5.6');
  const neon = parseAgy('gemini-4-neon-high\tGemini Neon (High)\ngemini-4-neon-xhigh\tGemini Neon (XHigh)\n');
  assert.equal(defaultModel('gemini', neon).id, 'gemini-4-neon-xhigh');
  assert.equal(defaultModel('codex', [{ id: 'gpt-7', name: 'GPT-7' }, { id: 'gpt-6.3-astra', name: 'GPT-6.3-Astra' }]).id, 'gpt-6.3-astra');
  assert.equal(defaultModel('codex', agentModels('codex', home)).id, 'a');
  assert.equal(defaultModel('gemini', []), null);
  assert.deepEqual(agentModels('shell', home), []);
  fs.rmSync(home, { recursive: true, force: true });
});
