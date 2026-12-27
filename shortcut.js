// Puts the app in the Start menu. Windows pins an app to the taskbar from there.
const { app, shell } = require('electron');
const path = require('path');

// The window and the shortcut carry the same id, so a pinned icon and the open window are one taskbar button.
const APP_ID = 'louzhang15.cmux-win';
const icon = path.join(__dirname, 'icon.ico');

function addToStartMenu() {
  const link = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'cmux for Windows.lnk');
  // Written at every start, so the shortcut follows the app when its folder moves.
  shell.writeShortcutLink(link, {
    target: process.execPath,
    args: `"${__dirname}"`,
    cwd: __dirname,
    icon,
    iconIndex: 0,
    appUserModelId: APP_ID,
    description: 'Terminal for Claude, Codex and Gemini',
  });
  return link;
}

module.exports = { APP_ID, icon, addToStartMenu };
