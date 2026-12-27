// The models each agent offers, for the model picker in an agent pane.
const { exec } = require('child_process');
const fs = require('fs');
const path = require('path');

// Claude Code's own aliases. Each one follows the newest model of its name.
// Fable is the newest family, so the picker marks it. The other names say that they follow their own latest version.
const CLAUDE = ['fable', 'opus', 'sonnet', 'haiku'].map((id, i) => {
  const name = id[0].toUpperCase() + id.slice(1);
  return { id, name: i ? `${name} (latest ${name})` : name };
});

// Codex keeps the list its server sent in this file.
function codexModels(home) {
  try {
    const { models } = JSON.parse(fs.readFileSync(path.join(home, '.codex', 'models_cache.json'), 'utf8'));
    return models
      .filter((m) => m.visibility === 'list' && typeof m.slug === 'string')
      .sort((a, b) => (a.priority ?? 99) - (b.priority ?? 99))
      .map((m) => ({ id: m.slug, name: String(m.display_name || m.slug) }));
  } catch {
    return []; // No list yet. The picker then offers only Codex's default model.
  }
}

// `agy models` prints one "id<tab>name" line per model.
const parseAgy = (text) =>
  text
    .split(/\r?\n/)
    .map((line) => line.split('\t'))
    .filter(([id, name]) => /^[\w.:-]+$/.test(id || '') && name)
    .map(([id, name]) => ({ id, name: name.trim() }));

let agy; // asked once per run, because it takes a few seconds
function agyModels() {
  agy ||= new Promise((resolve) => {
    // The shell lets Windows find agy.exe and also an agy.cmd. The command line is fixed text.
    exec('agy models', { windowsHide: true, timeout: 20000 }, (err, out) => {
      const models = err ? [] : parseAgy(out);
      if (!models.length) agy = null; // Not installed or offline: ask again next time.
      resolve(models);
    });
  });
  return agy;
}

function agentModels(agent, home) {
  if (agent === 'claude') return CLAUDE;
  if (agent === 'codex') return codexModels(home);
  if (agent === 'gemini') return agyModels();
  return [];
}

module.exports = { agentModels, codexModels, parseAgy };
