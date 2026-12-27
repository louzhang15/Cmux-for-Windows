// Presses a key combination for the whole computer.
// Windows voice typing starts only on Win+H, so the Speak button presses those keys.
const { execFile } = require('child_process');

function pressKeys(keys) {
  if (!keys.length || !keys.every((k) => Number.isInteger(k) && k > 0 && k < 256)) return Promise.reject(new Error('Not a key code'));
  const press = (key, up) => `[W.K]::keybd_event(${key},0,${up ? 2 : 0},[UIntPtr]::Zero)`;
  const script = [
    `$ErrorActionPreference = 'Stop'`,
    `Add-Type -Namespace W -Name K -MemberDefinition '[DllImport("user32.dll")] public static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);'`,
    ...keys.map((k) => press(k, false)),
    ...[...keys].reverse().map((k) => press(k, true)),
  ].join('; ');
  // Encoded, so no quoting rule of the command line can change the script.
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  return new Promise((resolve, reject) =>
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], { windowsHide: true, timeout: 20000 },
      (err) => (err ? reject(new Error('Windows did not take the keys')) : resolve())));
}

const WIN = 0x5b;
const H = 0x48;
const startDictation = () => pressKeys([WIN, H]);

module.exports = { pressKeys, startDictation };
