const test = require('node:test');
const assert = require('node:assert');
const { pressKeys } = require('../voice');

test('keys are pressed through Windows, and only key codes are accepted', async () => {
  await assert.rejects(pressKeys([]));
  await assert.rejects(pressKeys(['h']));
  await assert.rejects(pressKeys([300]));
  // 255 is a key code that no keyboard has and no program reads, so this presses nothing the user can notice.
  await pressKeys([255]);
});
