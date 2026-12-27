// The models each agent offers, for the model picker in an agent pane.
const { exec } = require('child_process');
const fs = require('fs');
const path = require('path');

// Claude Code's own aliases follow the newest model of their name. Fable is the newest family, so the picker marks it.
// Opus is named by its version, because that exact model is the one the user starts on.
const CLAUDE = [
  { id: 'fable', name: 'Fable' },
  { id: 'claude-opus-5-6', name: 'Opus 5.6' },
  { id: 'sonnet', name: 'Sonnet (latest Sonnet)' },
  { id: 'haiku', name: 'Haiku (latest Haiku)' },
];

// The model each agent starts on when its pane names none. The user chose these on 2026-12-27.
const PREFERRED = { claude: 'claude-opus-5-6', codex: 'gpt-6.3-astra', gemini: 'gemini-4-neon-xhigh' };
// That model while the agent still offers it. Otherwise the agent's newest one, which every list names first.
const defaultModel = (agent, models) => models.find((m) => m.id === PREFERRED[agent]) || models[0] || null;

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

module.exports = { agentModels, codexModels, parseAgy, defaultModel };
