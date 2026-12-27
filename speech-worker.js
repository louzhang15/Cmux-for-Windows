// One speech model for the Speak box, in a process of its own. It writes one phrase at a time, in the order they arrive.
const { pipeline, env } = require('@huggingface/transformers');
const Lib = require('./lib');

const send = (message) => process.parentPort.postMessage(message);
env.cacheDir = process.argv[2]; // the model is downloaded into this folder once

let told = '';
// English only. The 8-bit files are a quarter of the full size.
const model = pipeline('automatic-speech-recognition', process.argv[3], {
  dtype: 'q8',
  device: 'cpu',
  // The drafts are written again every second and gain nothing from more than two threads. The final words come about a second sooner with four.
  session_options: { intraOpNumThreads: /moonshine/.test(process.argv[3]) ? 2 : 4 },
  progress_callback: (p) => {
    // The largest file stands for the whole download. A model that is already here reports 100% at once, and that is no news.
    if (p.status !== 'progress' || !/decoder.*\.onnx$/.test(p.file) || p.progress >= 99.5) return;
    const line = `Getting the speech model, this one time only: ${Math.round(p.progress)}%`;
    if (line !== told) send({ status: (told = line) });
  },
});
model.catch(() => {}); // each phrase reports the failure itself

let turn = Promise.resolve();
process.parentPort.on('message', ({ data: { id, samples } }) => {
  turn = turn.then(async () => {
    try {
      const { text } = await (await model)(samples);
      send({ id, text: Lib.spokenWords(text) });
    } catch (err) {
      send({ id, error: `The speech engine could not write that: ${String(err.message).split('\n')[0].slice(0, 200)}` });
      if (await model.then(() => false, () => true)) process.exit(1); // The model did not load. The next phrase starts over, with a new download.
    }
  });
});
