const { contextBridge, ipcRenderer } = require('electron');

const on = (channel) => (fn) => ipcRenderer.on(channel, (_e, ...args) => fn(...args));
const send = (channel) => (...args) => ipcRenderer.send(channel, ...args);
const invoke = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);

contextBridge.exposeInMainWorld('cmux', {
  init: invoke('init'),
  save: send('save'),
  pickFolder: invoke('pick-folder'),
  createProject: invoke('create-project'),
  projects: invoke('projects'),
  projectDates: invoke('project-dates'),
  progress: invoke('progress'),
  onProgress: on('progress'),
  skills: invoke('skills'),
  voice: invoke('voice'),
  speech: invoke('speech'),
  transcribe: invoke('speech:transcribe'),
  onSpeech: on('speech:status'),
  models: invoke('models:list'),
  agentModels: invoke('agent-models'),
  usage: invoke('usage'),
  readModel: invoke('models:read'),
  modelChanged: invoke('models:changed'),
  branch: invoke('branch'),
  ports: invoke('ports'),
  pr: invoke('pr'),
  spawn: invoke('pty:spawn'),
  write: send('pty:write'),
  resize: send('pty:resize'),
  kill: send('pty:kill'),
  ack: send('pty:ack'),
  copy: send('copy'),
  paste: invoke('paste'),
  openExternal: send('open-external'),
  notify: send('notify'),
  onData: on('pty:data'),
  onExit: on('pty:exit'),
  onHook: on('hook'),
  onFocusPane: on('focus-pane'),
});
