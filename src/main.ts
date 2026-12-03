import { app, BrowserWindow, dialog, globalShortcut, ipcMain, Menu, nativeImage, protocol, screen, Tray } from 'electron';
import type { Rectangle } from 'electron';
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import koffi from 'koffi';
import { defaults, startupView } from './model';
import type { Action, Book, Position, Settings, View } from './model';

interface State {
  version: 1;
  settings: Settings;
  selected?: string;
  positions: Record<string, Position>;
  recent: string[];
  visible: boolean;
  last: View;
  shown: View[];
  bounds: Partial<Record<View, Rectangle>>;
}

const actions: Action[] = ['previous', 'next', 'toggle'];
const views: View[] = ['shelf', 'reader', 'contents', 'settings'];
const labels = { shelf: '书架', reader: '阅读窗', contents: '目录', settings: '阅读设置' };
const root = join(process.env.LOCALAPPDATA || app.getPath('appData'), 'Folio');
const library = join(root, 'Books');
const stateFile = join(root, 'state.json');
const launcherMs = process.env.FOLIO_LAUNCHER_MS;
const preparationPageMs = process.env.FOLIO_PREPARATION_PAGE_MS;
const startupTimes: Record<string, number> = {};
if (launcherMs !== undefined) startupTimes.mainScript = Math.round(process.uptime() * 1000);

function markStartup(stage: string) {
  if (launcherMs === undefined || Object.hasOwn(startupTimes, stage)) return;
  startupTimes[stage] = Math.round(process.uptime() * 1000);
}

function writeStartupLog() {
  if (launcherMs === undefined) return;
  const report = {
    startedAt: new Date().toISOString(),
    cacheHit: process.env.FOLIO_CACHE_HIT === '1',
    launcherMilliseconds: Number(launcherMs),
    preparationPageMilliseconds: preparationPageMs ? Number(preparationPageMs) : undefined,
    processMilliseconds: startupTimes
  };
  try { writeFileSync(join(root, 'startup-timing.json'), JSON.stringify(report, null, 2) + '\n'); }
  catch { /* diagnostic output must not delay or prevent startup */ }
}
const windows = new Map<View, BrowserWindow>();
const appFiles = new Set(['../ui/index.html', '../ui/folio.css', 'renderer.js']
  .map(file => pathToFileURL(join(__dirname, file)).href));
const books = new Map<string, Book>();
const registered = new Set<Action>();
let tray: Tray;
let state: State = { version: 1, settings: { ...defaults }, positions: {}, recent: [], visible: true, last: 'shelf', shown: [], bounds: {} };
let quitting = false;
let saving: ReturnType<typeof setTimeout> | undefined;
let imports: Promise<unknown> = Promise.resolve();
let shortcutError = '';
let automatic: ReturnType<typeof setInterval> | undefined;
let idle: ReturnType<typeof setTimeout> | undefined;
let repeat: ReturnType<typeof setInterval> | undefined;
const held = new Map<Action, ReturnType<typeof setInterval>>();
let keyState: ((key: number) => number) | undefined;

protocol.registerSchemesAsPrivileged([{ scheme: 'folio', privileges: { standard: true, secure: true } }]);

function save() {
  clearTimeout(saving);
  writeFileSync(stateFile + '.tmp', JSON.stringify(state), 'utf8');
  renameSync(stateFile + '.tmp', stateFile);
}

function scheduleSave() {
  clearTimeout(saving);
  saving = setTimeout(save, 300);
}

function initialize() {
  mkdirSync(library, { recursive: true });
  try {
    const stored: State = JSON.parse(readFileSync(stateFile, 'utf8'));
    if (stored.version === 1) state = { ...state, ...stored, settings: { ...defaults, ...stored.settings } };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      renameSync(stateFile, stateFile + '.recovery-' + Date.now());
    }
  }
  for (const entry of readdirSync(library, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    if (entry.name.startsWith('.import-')) {
      rmSync(join(library, entry.name), { recursive: true, force: true });
    } else if (/^[a-f0-9]{64}$/.test(entry.name)) {
      try {
        const book: Book = JSON.parse(readFileSync(join(library, entry.name, 'book.json'), 'utf8'));
        if (book.id === entry.name && book.chapters.length) books.set(book.id, book);
      } catch { /* a damaged book does not prevent startup */ }
    }
  }
}

function selected() { return state.selected ? books.get(state.selected) : undefined; }

function snapshot() {
  const book = selected();
  const position = book && state.positions[book.id];
  return { books: [...books.values()].sort((a, b) => recentRank(a.id) - recentRank(b.id)),
    book, position, positions: state.positions, settings: state.settings, shortcutError };
}

function recentRank(id: string) {
  const index = state.recent.indexOf(id);
  return index < 0 ? Number.MAX_SAFE_INTEGER : index;
}

function publish() {
  for (const window of windows.values()) window.webContents.send('snapshot', snapshot());
}

function clamp(bounds: Rectangle): Rectangle {
  const displays = screen.getAllDisplays();
  if (displays.some(({ workArea: area }) =>
    Math.min(area.x + area.width, bounds.x + bounds.width) - Math.max(area.x, bounds.x) >= Math.min(80, bounds.width) &&
    Math.min(area.y + area.height, bounds.y + bounds.height) - Math.max(area.y, bounds.y) >= Math.min(48, bounds.height))) {
    return bounds;
  }
  const area = screen.getPrimaryDisplay().workArea;
  const width = Math.min(bounds.width, area.width);
  const height = Math.min(bounds.height, area.height);
  return { width, height, x: Math.max(area.x, Math.min(bounds.x, area.x + area.width - width)),
    y: Math.max(area.y, Math.min(bounds.y, area.y + area.height - height)) };
}

function show(view: View) {
  if ((view === 'reader' || view === 'contents') && !selected()) view = 'shelf';
  const kind = view;
  let window = windows.get(kind);
  if (!window) {
    const reader = kind === 'reader';
    const bounds = state.bounds[kind];
    window = new BrowserWindow({
      width: reader ? 590 : 510, height: reader ? 540 : 620,
      ...(bounds && clamp(bounds)),
      minWidth: reader ? 0 : 290, minHeight: reader ? 0 : 240,
      title: `Folio · ${labels[kind]}`, show: false,
      frame: !reader, transparent: reader, resizable: true,
      alwaysOnTop: reader, skipTaskbar: true, fullscreenable: false,
      backgroundColor: reader ? '#00000000' : '#faf7f2',
      webPreferences: { preload: join(__dirname, 'preload.js'), sandbox: true, contextIsolation: true }
    });
    const created = window;
    windows.set(kind, created);
    created.setMenuBarVisibility(false);
    created.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    created.webContents.on('will-navigate', event => event.preventDefault());
    created.webContents.on('will-attach-webview', event => event.preventDefault());
    created.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    created.webContents.session.webRequest.onBeforeRequest((details, callback) => {
      const url = new URL(details.url);
      url.search = '';
      url.hash = '';
      callback({ cancel: !appFiles.has(url.href) && url.protocol !== 'folio:' && url.protocol !== 'data:' });
    });
    created.on('ready-to-show', () => {
      if (!created.isDestroyed() && state.shown.includes(kind)) {
        created.show();
        markStartup('firstWindowShown');
        writeStartupLog();
      }
    });
    const remember = () => { state.bounds[kind] = created.getNormalBounds(); scheduleSave(); };
    created.on('move', remember);
    created.on('resize', remember);
    created.on('focus', () => {
      state.last = kind;
      if (kind === 'contents') created.webContents.send('snapshot', snapshot());
      scheduleSave();
    });
    created.on('close', event => {
      if (quitting) return;
      event.preventDefault();
      hide(kind);
    });
    created.on('closed', () => windows.delete(kind));
    void created.loadFile(join(__dirname, '../ui/index.html'), { query: { view: kind } });
  } else {
    window.show();
    window.focus();
  }
  state.last = kind;
  if (!state.shown.includes(kind)) state.shown.push(kind);
  if (kind === 'reader') { state.visible = true; restartTimers(); }
  scheduleSave();
}

function hide(view: View) {
  windows.get(view)?.hide();
  state.shown = state.shown.filter(item => item !== view);
  if (view === 'reader') { state.visible = false; restartTimers(); }
  save();
}

function page(direction: number, manual: boolean) {
  if (!state.visible || !windows.get('reader')?.isVisible()) return;
  windows.get('reader')?.webContents.send('page', direction);
  if (manual) restartIdle();
}

function restartIdle() {
  clearTimeout(idle);
  if (state.settings.idle && state.visible) idle = setTimeout(() => hide('reader'), state.settings.idle * 1000);
}

function stopRepeat() { clearInterval(repeat); repeat = undefined; }

function restartTimers() {
  clearInterval(automatic);
  stopRepeat();
  restartIdle();
  if (state.visible && state.settings.automatic) {
    automatic = setInterval(() => page(1, false), state.settings.interval * 1000);
  }
}

function virtualKey(key: string) {
  const named: Record<string, number> = { Left: 37, Up: 38, Right: 39, Down: 40,
    PageUp: 33, PageDown: 34, Space: 32, Home: 36, End: 35, Ctrl: 17, Alt: 18, Shift: 16 };
  if (/^[A-Z0-9]$/.test(key)) return key.charCodeAt(0);
  if (/^F(?:[1-9]|1[0-2])$/.test(key)) return 111 + Number(key.slice(1));
  return named[key];
}

function handleAction(action: Action) {
  stopRepeat();
  if (action === 'toggle') {
    if (state.visible && windows.has('reader')) hide('reader'); else show('reader');
    return;
  }
  const direction = action === 'previous' ? -1 : 1;
  page(direction, true);
  if (!keyState || !state.visible) return;
  const keys = state.settings[action].split('+').map(virtualKey);
  let next = Date.now() + 350;
  repeat = setInterval(() => {
    if (!keys.every(key => keyState!(key) & 0x8000)) { stopRepeat(); return; }
    if (Date.now() >= next) { page(direction, true); next = Date.now() + 115; }
  }, 20);
}

function shortcutPressed(action: Action) {
  if (held.has(action)) return;
  if (keyState) {
    const keys = state.settings[action].split('+').map(virtualKey);
    const release = setInterval(() => {
      if (keys.every(key => keyState!(key) & 0x8000)) return;
      clearInterval(release);
      held.delete(action);
    }, 20);
    held.set(action, release);
  }
  handleAction(action);
}

function register(action: Action, accelerator: string) {
  try { return globalShortcut.register(accelerator, () => shortcutPressed(action)); }
  catch { return false; }
}

function registerAll() {
  for (const action of actions) {
    if (register(action, state.settings[action])) registered.add(action);
    else shortcutError = `无法注册 ${state.settings[action]}，请在阅读设置中改用其他快捷键。`;
  }
}

function changeShortcut(action: Action, accelerator: string) {
  const keys = accelerator.split('+');
  const modifiers = keys.slice(0, -1);
  if (keys.length < 2 || !keys.every(virtualKey) ||
    new Set(keys).size !== keys.length || !modifiers.every(key => ['Ctrl', 'Alt', 'Shift'].includes(key)) ||
    ['Ctrl', 'Alt', 'Shift'].includes(keys.at(-1)!)) return '请选择带修饰键的组合键。';
  if (state.settings[action] === accelerator && registered.has(action)) return '';
  if (actions.some(other => other !== action && state.settings[other] === accelerator) ||
    !register(action, accelerator)) return '快捷键已被其他操作或应用占用。';
  if (registered.has(action)) globalShortcut.unregister(state.settings[action]);
  registered.add(action);
  state.settings[action] = accelerator;
  shortcutError = actions.every(item => registered.has(item)) ? '' : '部分全局快捷键尚未注册。';
  save();
  publish();
  return '';
}

function importOne(source: string) {
  return new Promise<Book>((resolve, reject) => {
    const worker = new Worker(join(__dirname, 'importer.js'), { workerData: { source, library } });
    worker.once('message', (result: { book?: Book; error?: string }) => {
      if (result.book) resolve(result.book); else reject(new Error(result.error || '导入失败。'));
    });
    worker.once('error', reject);
    worker.once('exit', code => reject(new Error(`导入进程已退出（${code}）。`)));
  });
}

function importFiles(paths: string[]) {
  const work = imports.then(async () => {
    const errors: string[] = [];
    for (const source of paths) {
      try {
        const book = await importOne(source);
        books.set(book.id, book);
      } catch (error) {
        errors.push(`${source.split(/[\\/]/).at(-1)} · ${(error as Error).message}`);
      }
    }
    publish();
    return errors;
  });
  imports = work.catch(() => {});
  return work;
}

function open(id: string) {
  if (!books.has(id)) return;
  state.selected = id;
  state.recent = [id, ...state.recent.filter(item => item !== id)];
  save();
  publish();
  show('reader');
}

const mime: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.svg': 'image/svg+xml', '.webp': 'image/webp', '.avif': 'image/avif', '.bmp': 'image/bmp',
  '.css': 'text/css', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf'
};

function filePath(id: string, filename: string) {
  if (!books.has(id) || !filename.split('/').every(part => part && part !== '.' && part !== '..' &&
    !/[\\:\0]/.test(part) && !/[ .]$/.test(part))) throw new Error('资源路径无效。');
  return join(library, id, 'content', filename);
}

function configureIPC() {
  ipcMain.handle('snapshot', () => snapshot());
  ipcMain.handle('show', (_event, view: View) => { if (views.includes(view)) show(view); });
  ipcMain.handle('hide', (_event, view: View) => { if (views.includes(view)) hide(view); });
  ipcMain.handle('open', (_event, id: string) => open(id));
  ipcMain.handle('select-files', async () => {
    const reply = await dialog.showOpenDialog({
      properties: ['openFile', 'multiSelections'], filters: [{ name: '书籍', extensions: ['txt', 'epub'] }]
    });
    return importFiles(reply.filePaths);
  });
  ipcMain.handle('import-files', (_event, paths: string[]) => importFiles(paths));
  ipcMain.handle('chapter', async (_event, id: string, index: number) => {
    const chapter = books.get(id)?.chapters[index];
    if (!chapter) throw new Error('章节不存在。');
    return readFile(filePath(id, chapter.path), 'utf8');
  });
  ipcMain.handle('jump', (_event, index: number, fragment?: string) => {
    if (!selected()?.chapters[index]) return;
    show('reader');
    const reader = windows.get('reader')!;
    const send = () => reader.webContents.send('jump', index, fragment);
    if (reader.webContents.isLoadingMainFrame()) reader.webContents.once('did-finish-load', send);
    else send();
  });
  ipcMain.on('position', (event, id: string, position: Position) => {
    if (event.sender !== windows.get('reader')?.webContents) return;
    if (!books.get(id)?.chapters[position.chapter] || !Number.isInteger(position.block) ||
      !Number.isFinite(position.offset)) return;
    const previous = state.positions[id];
    state.positions[id] = position;
    scheduleSave();
    if (id === state.selected &&
        (previous?.chapter !== position.chapter || previous?.fragment !== position.fragment)) {
      windows.get('contents')?.webContents.send('snapshot', snapshot());
    }
  });
  ipcMain.on('activity', () => restartIdle());
  ipcMain.handle('settings', (_event, key: keyof Settings, value: unknown) => {
    if (!Object.hasOwn(defaults, key) || actions.includes(key as Action) || typeof value !== typeof defaults[key]) return;
    if (typeof value === 'number' && !Number.isFinite(value)) return;
    if (typeof value === 'number' && ((key === 'interval' && value < 1) || (key === 'idle' && value < 0))) return;
    Object.assign(state.settings, { [key]: value });
    restartTimers();
    save();
    publish();
  });
  ipcMain.handle('shortcut', (_event, action: Action, accelerator: string) =>
    actions.includes(action) ? changeShortcut(action, accelerator) : '快捷键无效。');
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => show(selected() ? 'reader' : 'shelf'));
  app.on('window-all-closed', () => {});
  app.on('before-quit', () => {
    quitting = true;
    globalShortcut.unregisterAll();
    for (const release of held.values()) clearInterval(release);
    clearInterval(automatic);
    clearTimeout(idle);
    stopRepeat();
    save();
  });
  void app.whenReady().then(() => {
    markStartup('electronReady');
    initialize();
    markStartup('libraryReady');
    if (process.platform === 'darwin') app.dock?.hide();
    if (process.platform === 'win32') keyState = koffi.load('user32.dll').func('short __stdcall GetAsyncKeyState(int)');
    protocol.handle('folio', async request => {
      try {
        const url = new URL(request.url);
        const filename = decodeURIComponent(url.pathname.slice(1));
        if (selected()?.id !== url.hostname) return new Response(null, { status: 404 });
        const type = mime[extname(filename).toLowerCase()];
        if (!type) return new Response(null, { status: 404 });
        const path = filePath(url.hostname, filename);
        if (!(await stat(path)).isFile()) return new Response(null, { status: 404 });
        return new Response(new Uint8Array(await readFile(path)), { headers: { 'Content-Type': type,
          'X-Content-Type-Options': 'nosniff', 'Access-Control-Allow-Origin': '*', 'Content-Security-Policy': "default-src 'none'" } });
      } catch { return new Response(null, { status: 404 }); }
    });
    configureIPC();
    registerAll();
    tray = new Tray(nativeImage.createFromPath(join(__dirname, '../ui/icon.png')));
    tray.setToolTip('Folio');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: '显示／隐藏阅读窗', click: () => handleAction('toggle') },
      { label: '书架', click: () => show('shelf') },
      { label: '目录', click: () => show('contents') },
      { label: '阅读设置', click: () => show('settings') },
      { type: 'separator' }, { label: '退出 Folio', click: () => app.quit() }
    ]));
    tray.on('double-click', () => handleAction('toggle'));
    const fitWindows = () => { for (const window of windows.values()) {
      const old = window.getBounds();
      const bounds = clamp(old);
      if (JSON.stringify(old) !== JSON.stringify(bounds)) window.setBounds(bounds);
    } };
    screen.on('display-removed', fitWindows);
    screen.on('display-metrics-changed', fitWindows);
    const next = startupView(Boolean(selected()), state.settings.launch, state.shown, state.last);
    state.shown = [];
    state.visible = false;
    markStartup('trayReady');
    writeStartupLog();
    if (next) show(next);
  }).catch(error => {
    dialog.showErrorBox('Folio 无法启动', String(error));
    app.exit(1);
  });
}
