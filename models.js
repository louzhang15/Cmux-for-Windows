// Finds and reads what a pane can show of an agent's work: 3D models, and artifacts, which are web pages, pictures and PDFs, or pages on claude.ai.
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { ARTIFACT } = require('./lib');

const TYPES = ['stl', '3mf', 'step', 'stp', 'obj', 'glb', 'gltf'];
const PAGES = ['html', 'htm', 'svg', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'pdf'];
const ending = (file) => path.extname(file).slice(1).toLowerCase();
const isModel = (file) => TYPES.includes(ending(file));
const isWork = (file) => isModel(file) || PAGES.includes(ending(file));
const isArtifact = (address) => address.match(ARTIFACT)?.[0] === address;
// The last two are written anew by tools after every turn, so they would always be the newest.
const SKIP = new Set(['node_modules', '.git', '.venv', 'venv', '__pycache__', 'dist-electron', '.next', 'graphify-out']);
const MAX_BYTES = 300 * 1024 * 1024;

// The works of a project folder, newest first, so what an agent just wrote is on top: {files, picked}, each work as {file, name, kind, changed, url, by}.
// made are the works that a pane's agent is known to have made, also outside the folder: [{file, title, at, by}], the newest first.
// pick is one file, as a path in the folder, a full path or an address. Stops at 5 folders deep and 300 files of a kind.
async function listWorks(root, made = [], pick = '') {
  const works = new Map();
  const key = (file) => (isArtifact(file) ? file : path.resolve(root, file).toLowerCase());
  const add = async (file, { title, at = 0, by } = {}) => {
    if (works.has(key(file))) return;
    if (isArtifact(file)) return works.set(file, { file, name: title || `claude.ai ${file.split('/').pop().slice(0, 8)}`, kind: 'page', changed: at, url: file, by });
    if (!isWork(file)) return;
    const full = path.resolve(root, file);
    const inside = path.relative(root, full);
    try {
      works.set(key(file), { file: full, name: /^\.\.|:/.test(inside) ? path.basename(full) : inside, kind: isModel(file) ? 'model' : 'page', changed: (await fs.promises.stat(full)).mtimeMs, url: pathToFileURL(full).href, by });
    } catch {
      // Deleted meanwhile.
    }
  };
  for (const work of made) await add(work.file, work);
  if (pick) await add(pick);
  // shortcut: stops after 20,000 folder entries so a huge folder cannot stall the list, raise it if files go missing.
  let budget = 20000;
  const walk = async (dir, depth) => {
    let entries;
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return; // A folder that cannot be read has nothing to show.
    }
    for (const e of entries) {
      if (budget-- <= 0) return;
      const file = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (depth < 5 && !SKIP.has(e.name)) await walk(file, depth + 1);
      } else await add(file);
    }
  };
  await walk(root, 0);
  const count = { model: 0, page: 0 };
  const files = [...works.values()].sort((a, b) => b.changed - a.changed).filter((w) => ++count[w.kind] <= 300);
  return { files, picked: pick ? works.get(key(pick)) : undefined };
}

// Reads only model files, whatever path the page asks for.
function readModel(file) {
  if (!isModel(file)) throw new Error('Not a 3D model file.');
  const { size, mtimeMs } = fs.statSync(file);
  if (size > MAX_BYTES) throw new Error('This file is larger than 300 MB.');
  return { data: fs.readFileSync(file), changed: mtimeMs };
}

// The work that a tool call of Claude made, as {file, title}, or undefined. Reading a file or listing artifacts makes nothing.
function madeWork({ hook_event_name: event, tool_name: tool, tool_input: input, tool_response: answer }) {
  if (event !== 'PostToolUse' || !/^(Write|Edit|Artifact)$|artifacts?__(publish_files|publish_version|edit_version|create_from_type)$/.test(tool)) return undefined;
  // The local file comes first, because it shows without a sign-in.
  const files = [input?.file_path, ...[].concat(input?.files || []).map((f) => f?.path)];
  const file = files.find((f) => typeof f === 'string' && isWork(f)) || (/artifact/i.test(tool) && JSON.stringify(answer || '').match(ARTIFACT)?.[0]);
  return file ? { file, title: typeof input?.title === 'string' ? input.title.slice(0, 80) : undefined } : undefined;
}

module.exports = { listWorks, readModel, madeWork };
