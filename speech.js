// Speech to text for the Speak box. The recognizer runs in a process of its own and starts with the first phrase,
// so the window never waits on it and the app starts as fast as before.
const { utilityProcess } = require('electron');
const os = require('os');
const path = require('path');

const RATE = 16000; // samples a second, the rate the recognizer was trained on
const modelDir = () => path.join(os.homedir(), '.cmux-win', 'speech'); // outside the app's data folder, so every copy of the app shares one download
// A stand-in for the tests, which have no recognizer: it reports how much sound it was given.
const fake = () => process.env.CMUX_SPEECH === 'fake';

function installed() {
  if (fake()) return true;
  try {
    require.resolve('@huggingface/transformers');
    return true;
  } catch {
    return false;
  }
}

// Two models, each in a process of its own, so a phrase being finished never holds up the words of the next one.
const MODELS = {
  // Writes a phrase while it is still being said. Five seconds of speech take it a quarter of a second, and its punctuation is rough.
  draft: 'onnx-community/moonshine-base-ONNX',
  // Writes the phrase once more when it has ended. It takes five times as long, and its text is cleaner.
  final: 'onnx-community/whisper-small.en',
};

const children = {}; // 'draft' or 'final' -> its process
let asked = 0;
let idle;
const waiting = new Map(); // request number -> {child, resolve, reject}

// The recognizers hold their models in memory, so they are stopped after ten minutes without a phrase.
function rest() {
  clearTimeout(idle);
  idle = setTimeout(() => waiting.size || stop(), 10 * 60 * 1000);
}

function start(kind, onStatus) {
  rest();
  const child = utilityProcess.fork(path.join(__dirname, 'speech-worker.js'), [modelDir(), MODELS[kind]], { serviceName: `cmux speech ${kind}` });
  children[kind] = child;
  child.on('message', (m) => {
    if (m.status) return onStatus(m.status);
    const phrase = waiting.get(m.id);
    waiting.delete(m.id);
    if (m.error) phrase?.reject(new Error(m.error));
    else phrase?.resolve(m.text);
    rest();
  });
  child.on('exit', () => {
    if (children[kind] === child) delete children[kind];
    for (const [id, phrase] of waiting) {
      if (phrase.child !== child) continue;
      waiting.delete(id);
      phrase.reject(new Error('The speech engine stopped. Press the microphone to try again.'));
    }
  });
}

// Text for up to 40 seconds of sound, given as samples between -1 and 1 at 16 kHz.
// A draft is a phrase that is still being said: it goes to the fast model.
function transcribe(samples, onStatus = () => {}, draft = false) {
  if (!(samples instanceof Float32Array) || !samples.length || samples.length > RATE * 40) return Promise.reject(new Error('Not a phrase of sound'));
  if (fake()) return Promise.resolve(`${draft ? 'hearing' : 'heard'} ${(samples.length / RATE).toFixed(1)} s`);
  const kind = draft ? 'draft' : 'final';
  if (!children[kind]) start(kind, onStatus);
  const child = children[kind];
  return new Promise((resolve, reject) => {
    waiting.set(++asked, { child, resolve, reject });
    child.postMessage({ id: asked, samples });
  });
}

// Loads the models before the first phrase is said, so that phrase does not wait for them.
const warm = (onStatus = () => {}) => fake() || Object.keys(MODELS).forEach((kind) => children[kind] || start(kind, onStatus));
const stop = () => Object.values(children).forEach((child) => child.kill());

module.exports = { installed, transcribe, warm, stop, modelDir, RATE };
