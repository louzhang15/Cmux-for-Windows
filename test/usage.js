const test = require('node:test');
const assert = require('node:assert');
const { parseClaude, parseCodex, parseGemini } = require('../usage');
const { ANSWERS } = require('./answers');

test('each agent\'s answer becomes its session and its week', () => {
  const resets = Date.parse('2026-12-28T23:00:00Z');
  assert.deepEqual(parseClaude(ANSWERS.claude), [
    { name: 'Session', used: 6, resets, only: undefined }, { name: 'Week', used: 28, resets, only: undefined }, { name: 'Week', used: 46, resets, only: 'Fable' }]);
  assert.deepEqual(parseCodex(ANSWERS.codex), [{ name: 'Session', used: 85, resets: 1798406657000 }, { name: 'Week', used: 3, resets: 1798953238000 }]);
  assert.deepEqual(parseGemini(ANSWERS.gemini), [{ name: 'Session', used: 0, resets: 0 }, { name: 'Week', used: 21, resets: Date.parse('2027-01-02T01:03:04Z') }]);
});
