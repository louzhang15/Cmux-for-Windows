// How much of each agent's plan is used up. Each agent's own program is asked, so no sign-in is read here and no prompt is sent.
const { exec } = require('child_process');
const os = require('os');

// A limit is {name, used, resets, only}: percent used, when it starts again in ms, and the model it is for when it is not for all of them.
const rows = (out) => out.split('\n').filter((line) => line.startsWith('{')).map((line) => JSON.parse(line));

const parseClaude = (out) =>
  rows(out).find((m) => m.usage_report).usage_report.rate_limits.limits.map((l) => ({
    name: l.group === 'session' ? 'Session' : 'Week',
    used: Math.round(l.percent),
    resets: Date.parse(l.resets_at) || 0,
    only: l.scope?.model?.display_name,
  }));

function parseCodex(out) {
  const { primary, secondary } = rows(out).find((m) => m.id === 2).result.rateLimits;
  return [primary, secondary].filter(Boolean).map((w) => ({
    name: w.windowDurationMins > 1440 ? 'Week' : 'Session',
    used: Math.round(w.usedPercent),
    resets: w.resetsAt * 1000,
  }));
}

// Antigravity has a second group for the Claude and GPT models it offers. Only Gemini's own is shown.
const parseGemini = (out) =>
  JSON.parse(out).command.data.groups.find((g) => /^gemini/i.test(g.name)).buckets
    .map((b) => ({ name: b.window === 'weekly' ? 'Week' : 'Session', used: Math.round(100 - b.remaining_fraction * 100), resets: Date.parse(b.reset_time) || 0 }))
    .sort((a, b) => a.name.localeCompare(b.name));

// Codex answers over its standard input and output, and ends when the input closes.
const CODEX = [
  { id: 1, method: 'initialize', params: { clientInfo: { name: 'cmux-win', version: '0.1.0' } } },
  { method: 'initialized' },
  { id: 2, method: 'account/rateLimits/read' },
].map((m) => JSON.stringify(m) + '\n').join('');

const ASK = {
  claude: { command: 'claude -p /usage --output-format stream-json --verbose --no-session-persistence --setting-sources ""', parse: parseClaude },
  codex: { command: 'codex app-server', input: CODEX, parse: parseCodex },
  gemini: { command: 'agy usage --json', parse: parseGemini },
};

// The limits of one agent, or [] when it is not installed, not signed in, offline or answers in a new form.
const limits = ({ command, input, parse }) =>
  new Promise((resolve) => {
    // The shell lets Windows find an .exe and also a .cmd. The command lines are fixed text.
    // The temporary folder is never listed as a project, so the question leaves no trace in the project list.
    const p = exec(command, { cwd: os.tmpdir(), windowsHide: true, timeout: 25000 }, (_err, out) => {
      p.stdin.destroy();
      try {
        resolve(parse(out));
      } catch {
        resolve([]);
      }
    });
    p.stdin.on('error', () => {}); // The program ended before it read its input.
    if (!input) return p.stdin.end();
    p.stdin.write(input);
    let seen = '';
    p.stdout.on('data', (data) => /^\{"id":2\b/m.test((seen += data)) && p.stdin.end());
  });

let asking = null; // Two questions at the same time share one answer.
const usage = () =>
  (asking ||= Promise.all(Object.entries(ASK).map(async ([agent, how]) => [agent, await limits(how)]))
    .then(Object.fromEntries)
    .finally(() => (asking = null)));

module.exports = { usage, parseClaude, parseCodex, parseGemini };
