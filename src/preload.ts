import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { Action, Position, Settings, View } from './model';

contextBridge.exposeInMainWorld('folio', {
  snapshot: () => ipcRenderer.invoke('snapshot'),
  onSnapshot: (callback: (value: unknown) => void) => ipcRenderer.on('snapshot', (_event, value) => callback(value)),
  onPage: (callback: (direction: number) => void) => ipcRenderer.on('page', (_event, direction) => callback(direction)),
  onJump: (callback: (index: number, fragment?: string) => void) =>
    ipcRenderer.on('jump', (_event, index, fragment) => callback(index, fragment)),
  show: (view: View) => ipcRenderer.invoke('show', view),
  hide: (view: View) => ipcRenderer.invoke('hide', view),
  open: (id: string) => ipcRenderer.invoke('open', id),
  select: () => ipcRenderer.invoke('select-files'),
  drop: (files: File[]) => ipcRenderer.invoke('import-files', files.map(file => webUtils.getPathForFile(file)).filter(Boolean)),
  chapter: (id: string, index: number) => ipcRenderer.invoke('chapter', id, index),
  jump: (index: number, fragment?: string) => ipcRenderer.invoke('jump', index, fragment),
  position: (id: string, value: Position) => ipcRenderer.send('position', id, value),
  activity: () => ipcRenderer.send('activity'),
  configure: (key: keyof Settings, value: Settings[keyof Settings]) => ipcRenderer.invoke('settings', key, value),
  shortcut: (action: Action, value: string) => ipcRenderer.invoke('shortcut', action, value)
});
