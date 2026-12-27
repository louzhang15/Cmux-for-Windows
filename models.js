// Finds and reads the 3D model files of a project folder, for the 3D model pane.
const fs = require('fs');
const path = require('path');

const TYPES = ['stl', '3mf', 'step', 'stp', 'obj', 'glb', 'gltf'];
const isModel = (file) => TYPES.includes(path.extname(file).slice(1).toLowerCase());
const SKIP = new Set(['node_modules', '.git', '.venv', 'venv', '__pycache__', 'dist-electron']);
const MAX_BYTES = 300 * 1024 * 1024;

// Newest first, so the file an agent just wrote is on top. Stops at 5 folders deep and 300 files.
async function listModels(root) {
  const found = [];
  // shortcut: stops after 20,000 folder entries so a huge folder cannot stall the list, raise it if models go missing.
  let budget = 20000;
  const walk = async (dir, depth) => {
    let entries;
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return; // A folder that cannot be read has no models to show.
    }
    for (const e of entries) {
      if (budget-- <= 0) return;
      const file = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (depth < 5 && !SKIP.has(e.name)) await walk(file, depth + 1);
      } else if (isModel(e.name)) {
        try {
          found.push({ file, name: path.relative(root, file), changed: (await fs.promises.stat(file)).mtimeMs });
        } catch {
          // Deleted while listing.
        }
      }
    }
  };
  await walk(root, 0);
  return found.sort((a, b) => b.changed - a.changed).slice(0, 300);
}

// Reads only model files, whatever path the page asks for.
function readModel(file) {
  if (!isModel(file)) throw new Error('Not a 3D model file.');
  const { size, mtimeMs } = fs.statSync(file);
  if (size > MAX_BYTES) throw new Error('This file is larger than 300 MB.');
  return { data: fs.readFileSync(file), changed: mtimeMs };
}

const changedAt = (file) => (isModel(file) && fs.existsSync(file) ? fs.statSync(file).mtimeMs : 0);

module.exports = { TYPES, isModel, listModels, readModel, changedAt };
