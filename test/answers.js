// Shortened answers of Claude Code 2.1.358, Codex 0.180.0 and Antigravity CLI 1.6.4. The window test's stand-ins give them too.
const claudeLimit = (group, percent, name) => ({ group, percent, resets_at: '2026-12-28T23:00:00+00:00', scope: name ? { model: { display_name: name } } : null });
const ANSWERS = {
  claude: '{"type":"system"}\n' + JSON.stringify({ type: 'assistant', usage_report: { rate_limits: { limits: [claudeLimit('session', 6), claudeLimit('weekly', 28), claudeLimit('weekly', 46, 'Fable')] } } }) + '\n{"type":"result"}\n',
  codex: '{"id":1,"result":{}}\n{"id":2,"result":{"rateLimits":{"primary":{"usedPercent":85,"windowDurationMins":300,"resetsAt":1798406657},"secondary":{"usedPercent":3,"windowDurationMins":10080,"resetsAt":1798953238}}}}\n',
  gemini: JSON.stringify({ command: { data: { groups: [
    { name: 'Claude and GPT models', buckets: [{ window: '5h', remaining_fraction: 0.5 }] },
    { name: 'Gemini Models', buckets: [{ window: 'weekly', remaining_fraction: 0.7917, reset_time: '2027-01-02T01:03:04Z' }, { window: '5h', remaining_fraction: 1 }] },
  ] } } }) + '\n',
};
module.exports = { ANSWERS };
