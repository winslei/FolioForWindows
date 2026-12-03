import DOMPurify from 'dompurify';
import type { Action, Book, Position, Settings, View } from './model';

interface Snapshot {
  books: Book[];
  book?: Book;
  position?: Position;
  positions: Record<string, Position>;
  settings: Settings;
  shortcutError: string;
}

declare global {
  interface Window {
    folio: {
      snapshot(): Promise<Snapshot>;
      onSnapshot(callback: (value: Snapshot) => void): void;
      onPage(callback: (direction: number) => void): void;
      onJump(callback: (index: number, fragment?: string) => void): void;
      show(view: View): Promise<void>;
      hide(view: View): Promise<void>;
      open(id: string): Promise<void>;
      select(): Promise<string[]>;
      drop(files: File[]): Promise<string[]>;
      chapter(id: string, index: number): Promise<string>;
      jump(index: number, fragment?: string): Promise<void>;
      position(id: string, value: Position): void;
      activity(): void;
      configure(key: keyof Settings, value: Settings[keyof Settings]): Promise<void>;
      shortcut(action: Action, value: string): Promise<string>;
    };
  }
}

const api = window.folio;
const view = new URLSearchParams(location.search).get('view') as View;
const app = document.querySelector<HTMLElement>('#app')!;
const status = document.querySelector<HTMLElement>('#status')!;
document.body.dataset.view = view;
let snapshot: Snapshot;
let importing = false;
let chapter = 0;
let generation = 0;
let loading = false;
let expanding = false;
let lastWheel = 0;
let lastPosition: Position | undefined;
let activeFragment: string | undefined;
let idleFrame = 0;
let pendingJump: { index: number; fragment?: string } | undefined;

function element<K extends keyof HTMLElementTagNameMap>(tag: K, value?: string) {
  const node = document.createElement(tag);
  if (value !== undefined) node.textContent = value;
  return node;
}

function button(label: string, action: () => unknown) {
  const node = element('button', label);
  node.addEventListener('click', () => void action());
  return node;
}

function message(value: string) { status.textContent = value; }

async function importFiles(operation: () => Promise<string[]>) {
  if (importing) return;
  importing = true;
  renderShelf();
  message('正在导入书籍…');
  try { message((await operation()).join('\n')); }
  catch (error) { message(String(error)); }
  finally { importing = false; renderShelf(); }
}

function renderShelf() {
  const header = element('header');
  const add = button('导入书籍', () => importFiles(api.select));
  add.disabled = importing;
  header.append(element('h1', '书架'), add);
  app.replaceChildren(header);
  if (!snapshot.books.length) app.append(element('p', '将 TXT 或 EPUB 拖到这里，或点击导入书籍。'));
  for (const book of snapshot.books) {
    const entry = button(book.title, () => api.open(book.id));
    entry.className = 'entry';
    const position = snapshot.positions[book.id];
    entry.append(element('small', book.chapters[position?.chapter ?? 0]?.title ?? ''));
    app.append(entry);
  }
}

function renderContents(rebuild: boolean) {
  const book = snapshot.book;
  if (rebuild) app.replaceChildren(element('h1', '目录'));
  if (!book) return;
  const active = snapshot.position?.chapter ?? 0;
  const currentPath = book.chapters[active]?.path;
  let marked = book.contents.findIndex(item => item.path === currentPath &&
    item.fragment === snapshot.position?.fragment);
  if (marked < 0) marked = book.contents.findIndex(item => item.path === currentPath);
  if (marked < 0) {
    const preceding = new Set(book.chapters.slice(0, active).map(item => item.path));
    book.contents.forEach((item, index) => { if (preceding.has(item.path)) marked = index; });
  }
  if (!rebuild) {
    const previous = app.querySelector('[aria-current]');
    const current = app.querySelectorAll('.entry')[marked];
    if (previous !== current) {
      previous?.removeAttribute('aria-current');
      current?.setAttribute('aria-current', 'location');
    }
    return;
  }
  app.append(element('p', book.title));
  let current: HTMLElement | undefined;
  book.contents.forEach((item, index) => {
    const entry = button(item.title, () => api.jump(book.chapters.findIndex(target => target.path === item.path), item.fragment));
    entry.className = 'entry';
    if (index === marked) { current = entry; entry.setAttribute('aria-current', 'location'); }
    app.append(entry);
  });
  current?.scrollIntoView({ block: 'nearest' });
}

function setting(parent: HTMLElement, label: string, key: keyof Settings,
  control: HTMLInputElement | HTMLSelectElement, formatValue?: (value: number) => string) {
  const row = element('label', label);
  row.className = 'setting';
  const value = snapshot.settings[key];
  if (control instanceof HTMLInputElement && control.type === 'checkbox') control.checked = Boolean(value);
  else control.value = String(value);
  control.addEventListener('change', () => {
    const result = typeof value === 'boolean' && control instanceof HTMLInputElement ? control.checked :
      typeof value === 'number' ? Number(control.value) : control.value;
    void api.configure(key, result);
  });
  if (formatValue && control instanceof HTMLInputElement) {
    const group = element('span');
    group.className = 'setting-range';
    const display = element('span');
    const updateValue = () => {
      const text = formatValue(control.valueAsNumber);
      display.textContent = text;
      control.setAttribute('aria-valuetext', text);
    };
    control.setAttribute('aria-label', label);
    display.setAttribute('aria-hidden', 'true');
    control.addEventListener('input', updateValue);
    updateValue();
    group.append(control, display);
    row.append(group);
  } else row.append(control);
  parent.append(row);
}

function renderSettings() {
  const types = (type: string, min?: number, max?: number, step?: number) => {
    const input = element('input');
    input.type = type;
    if (min !== undefined) input.min = String(min);
    if (max !== undefined) input.max = String(max);
    if (step !== undefined) input.step = String(step);
    return input;
  };
  const select = (choices: Record<string, string>) => {
    const input = element('select');
    for (const [value, label] of Object.entries(choices)) {
      const option = element('option', label);
      option.value = value;
      input.append(option);
    }
    return input;
  };
  const form = element('section');
  app.replaceChildren(element('h1', '阅读设置'), form);
  form.append(element('h2', '窗口'));
  setting(form, '只显示正文', 'clean', types('checkbox'));
  setting(form, '启动时阅读窗', 'launch', select({ restore: '恢复上次状态', show: '每次显示', hide: '每次隐藏' }));
  form.append(element('h2', '排版'));
  setting(form, '字体', 'font', select({ system: '系统字体', 'Microsoft YaHei': '微软雅黑',
    SimSun: '宋体', KaiTi: '楷体', Georgia: 'Georgia' }));
  setting(form, '字号', 'size', types('range', 10, 48, 1), value => `${value} px`);
  setting(form, '行间距', 'line', types('range', 0.7, 4, 0.05), value => `${value} 倍`);
  setting(form, '段落间距', 'gap', types('range', 0, 4, 0.05), value => `${value} em`);
  setting(form, '文字颜色', 'ink', types('color'));
  setting(form, '背景颜色', 'paper', types('color'));
  setting(form, '背景不透明度', 'opacity', types('range', 0, 1, 0.01), value => `${Math.round(value * 100)}%`);
  form.append(element('h2', '翻页'));
  setting(form, '整本书连续滚动', 'continuous', types('checkbox'));
  if (!snapshot.settings.continuous) setting(form, '滚轮逐页翻动', 'wheelPaging', types('checkbox'));
  setting(form, '定时翻页', 'automatic', types('checkbox'));
  setting(form, '翻页间隔（秒）', 'interval', types('number', 1, 600, 1));
  setting(form, '无操作自动隐藏', 'idle', select({ 0: '关闭', 15: '15 秒', 30: '30 秒',
    60: '1 分钟', 120: '2 分钟', 300: '5 分钟', 600: '10 分钟' }));
  form.append(element('h2', '全局快捷键'));
  const labels = { previous: '向前', next: '向后', toggle: '显示／隐藏' } as const;
  for (const action of Object.keys(labels) as Action[]) {
    const row = element('div', labels[action]);
    row.className = 'setting';
    const recorder = button(snapshot.settings[action], () => {
      recorder.dataset.recording = 'true';
      recorder.textContent = '按下组合键';
      recorder.focus();
    });
    recorder.addEventListener('blur', () => {
      delete recorder.dataset.recording;
      recorder.textContent = snapshot.settings[action];
    });
    recorder.addEventListener('keydown', async event => {
      if (!recorder.dataset.recording) return;
      event.preventDefault();
      if (['Control', 'Alt', 'Shift', 'Meta'].includes(event.key)) return;
      delete recorder.dataset.recording;
      const translated = event.key.replace(/^Arrow/, '').replace(/^ $/, 'Space');
      const key = translated.length === 1 ? translated.toUpperCase() : translated;
      const value = [event.ctrlKey && 'Ctrl', event.altKey && 'Alt', event.shiftKey && 'Shift', key].filter(Boolean).join('+');
      recorder.textContent = snapshot.settings[action];
      if (key !== 'Escape') message(await api.shortcut(action, value));
    });
    row.append(recorder);
    form.append(row);
  }
  message(snapshot.shortcutError);
}

const toolbar = element('header');
toolbar.className = 'reader-toolbar';
const title = element('strong');
toolbar.append(title, button('书架', () => api.show('shelf')), button('目录', () => api.show('contents')),
  button('向前', () => turn(-1, true)), button('向后', () => turn(1, true)),
  button('设置', () => api.show('settings')), button('隐藏', () => api.hide('reader')));
const cleanBar = element('div');
cleanBar.className = 'clean-drag';
const reader = element('main');
reader.className = 'reader';
reader.tabIndex = 0;

function appearance() {
  const settings = snapshot.settings;
  toolbar.hidden = settings.clean;
  cleanBar.hidden = !settings.clean;
  const css = document.body.style;
  css.setProperty('--ink', settings.ink);
  css.setProperty('--paper', settings.paper + Math.round(settings.opacity * 255).toString(16).padStart(2, '0'));
  css.setProperty('--reader-font', settings.font === 'system' ? 'system-ui' : JSON.stringify(settings.font));
  css.setProperty('--reader-size', settings.size + 'px');
  css.setProperty('--reader-line', String(settings.line));
  css.setProperty('--reader-gap', settings.gap + 'em');
}

function safeResource(value: string, base: URL) {
  try {
    const url = new URL(value, base);
    if (url.protocol === 'folio:' && url.hostname === base.hostname) return url;
  } catch { /* unresolvable resource */ }
}

async function section(book: Book, index: number, continuous: boolean) {
  const item = book.chapters[index];
  const html = await api.chapter(book.id, index);
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  const base = new URL('folio://' + book.id + '/' + item.path.split('/').map(encodeURIComponent).join('/'));
  const storedStyles = [...parsed.querySelectorAll('link[rel="stylesheet"],style')];
  const content = DOMPurify.sanitize(parsed.body, {
    RETURN_DOM_FRAGMENT: true, FORBID_TAGS: ['style', 'link', 'iframe', 'form', 'input', 'button', 'audio', 'video', 'foreignObject'],
    FORBID_ATTR: continuous ? ['style', 'srcset', 'ping', 'target'] : ['srcset', 'ping', 'target']
  });
  if (!content) throw new Error('无法解析正文。');
  for (const image of content.querySelectorAll('img,image')) {
    const attribute = image.tagName.toLowerCase() === 'image' ? 'href' : 'src';
    const reference = image.getAttribute(attribute) || image.getAttribute('xlink:href');
    const source = reference && safeResource(reference, base);
    image.removeAttribute('xlink:href');
    if (source) image.setAttribute(attribute, source.href);
    else image.removeAttribute(attribute);
    if (image instanceof HTMLImageElement) image.loading = 'lazy';
  }
  for (const link of content.querySelectorAll('a')) {
    const destination = safeResource(link.getAttribute('href') || '', base);
    link.removeAttribute('href');
    if (!destination) continue;
    let path: string;
    try { path = decodeURIComponent(destination.pathname.slice(1)); } catch { continue; }
    const chapterIndex = book.chapters.findIndex(item => item.path === path);
    if (chapterIndex < 0) continue;
    link.href = '#';
    link.addEventListener('click', event => {
      event.preventDefault();
      let fragment = destination.hash.slice(1);
      try { fragment = decodeURIComponent(fragment); } catch { /* keep the original fragment */ }
      if (snapshot.book?.id === book.id) void jump(chapterIndex, fragment);
    });
  }
  const host = element('section');
  host.dataset.chapter = String(index);
  const shadow = host.attachShadow({ mode: 'open' });
  if (!continuous) {
    for (const style of storedStyles) {
      if (style.tagName === 'STYLE') shadow.append(element('style', style.textContent || ''));
      else {
        const href = safeResource(style.getAttribute('href') || '', base);
        if (href) {
          const link = element('link');
          link.rel = 'stylesheet';
          link.href = href.href;
          shadow.append(link);
        }
      }
    }
  }
  const style = element('style', `
    :host { display: block; overflow: clip; }
    article { display: flow-root; padding: .4em 0; overflow-wrap: anywhere; }
    body { margin: 0; }
    img, svg { max-width: 100%; height: auto; }
    a { color: inherit; }
    ${continuous ? 'p { margin: 0 0 var(--reader-gap); }' : ''}
  `);
  const article = element('article');
  const body = element('body');
  if (!continuous) {
    body.className = parsed.body.className;
    if (parsed.body.id) body.id = parsed.body.id;
    body.style.cssText = parsed.body.style.cssText;
  }
  body.append(content);
  article.append(body);
  shadow.append(style, article);
  return host;
}

function blocks(host: Element) {
  const article = host.shadowRoot!.querySelector('article')!;
  const list = [...article.querySelectorAll('p,h1,h2,h3,h4,h5,h6,li,figure,pre,blockquote,img')];
  return list.length ? list : [article];
}

function chapterHost(index: number) {
  return reader.querySelector<HTMLElement>(`section[data-chapter="${index}"]`);
}

function record() {
  if (loading || !snapshot?.book) return;
  const top = reader.getBoundingClientRect().top;
  const sections = [...reader.querySelectorAll<HTMLElement>('section[data-chapter]')];
  const host = sections.find(node => node.getBoundingClientRect().bottom > top + 1) ?? sections.at(-1);
  if (!host) return;
  const list = blocks(host);
  const index = Math.max(0, list.findIndex(node => node.getBoundingClientRect().bottom > top + 1));
  const box = list[index].getBoundingClientRect();
  const anchors = host.shadowRoot!.querySelectorAll<HTMLElement>('[id]');
  const fragment = [...anchors].filter(node => node.getBoundingClientRect().top <= top + 3).at(-1)?.id;
  const position = { chapter: Number(host.dataset.chapter), block: index, fragment,
    offset: Math.max(0, Math.min(1, (top - box.top) / Math.max(1, box.height))) };
  chapter = position.chapter;
  if (!lastPosition || position.chapter !== lastPosition.chapter || position.block !== lastPosition.block || position.fragment !== lastPosition.fragment ||
    Math.abs(position.offset - lastPosition.offset) > 0.01) {
    lastPosition = position;
    api.position(snapshot.book.id, position);
  }
}

function restore(host: HTMLElement, position: Position, fragment?: string) {
  const list = blocks(host);
  const block = (fragment && host.shadowRoot!.getElementById(fragment)) || list[position.block] || list[0];
  const box = block.getBoundingClientRect();
  reader.scrollTop += box.top - reader.getBoundingClientRect().top + (fragment ? 0 : position.offset * box.height);
}

async function load(position: Position, fragment?: string, end = false) {
  const book = snapshot.book;
  if (!book) return;
  const current = ++generation;
  loading = true;
  expanding = false;
  chapter = Math.max(0, Math.min(position.chapter, book.chapters.length - 1));
  const startingChapter = chapter;
  title.textContent = book.title;
  const continuous = snapshot.settings.continuous;
  activeFragment = fragment;
  message('');
  try {
    const first = await section(book, startingChapter, continuous);
    if (current !== generation) return;
    const next = continuous && book.chapters[startingChapter + 1] ?
      await section(book, startingChapter + 1, true) : undefined;
    if (current !== generation) return;
    reader.replaceChildren(...(next ? [first, next] : [first]));
    reader.scrollTop = 0;
    if (end) reader.scrollTop = reader.scrollHeight;
    else restore(first, position, fragment);
    loading = false;
    record();
    void expand();
  } catch (error) {
    if (current === generation) { loading = false; message('无法读取章节。' + String(error)); }
  }
}

async function expand() {
  const book = snapshot?.book;
  if (!book || loading || expanding || !snapshot.settings.continuous) return;
  const first = reader.firstElementChild as HTMLElement | null;
  const last = reader.lastElementChild as HTMLElement | null;
  if (!first || !last) return;
  const head = Number(first.dataset.chapter) - 1;
  const tail = Number(last.dataset.chapter) + 1;
  const before = reader.scrollTop < reader.clientHeight && head >= 0;
  const after = reader.scrollHeight - reader.scrollTop < reader.clientHeight * 2.5 && tail < book.chapters.length;
  if (!before && !after) return;
  const current = generation;
  expanding = true;
  try {
    if (before) {
      const host = await section(book, head, true);
      if (current !== generation) return;
      const scroll = reader.scrollTop;
      const top = first.getBoundingClientRect().top;
      reader.prepend(host);
      reader.scrollTop = scroll + first.getBoundingClientRect().top - top;
    }
    if (after) {
      const host = await section(book, tail, true);
      if (current !== generation) return;
      reader.append(host);
    }
  } catch (error) {
    if (current === generation) message('无法读取相邻章节。' + String(error));
    return;
  } finally {
    if (current === generation) expanding = false;
  }
  if (current === generation) void expand();
}

async function jump(index: number, fragment?: string) {
  const position = { chapter: index, block: 0, offset: 0 };
  const host = chapterHost(index);
  if (host && !loading) { activeFragment = fragment; restore(host, position, fragment); record(); }
  else await load(position, fragment);
}

function turn(direction: number, manual: boolean) {
  if (manual) api.activity();
  if (loading || !snapshot?.book) return;
  const atEnd = reader.scrollTop + reader.clientHeight >= reader.scrollHeight - 2;
  if (!snapshot.settings.continuous && (direction > 0 ? atEnd : reader.scrollTop <= 1)) {
    const index = chapter + direction;
    if (snapshot.book.chapters[index]) void load({ chapter: index, block: 0, offset: 0 }, undefined, direction < 0);
    return;
  }
  activeFragment = undefined;
  reader.scrollBy({ top: direction * Math.max(1, reader.clientHeight - 28), behavior: 'instant' });
  record();
  void expand();
}

function receive(value: Snapshot) {
  const previous = snapshot;
  snapshot = value;
  if (view === 'shelf') renderShelf();
  if (view === 'contents') renderContents(!previous || previous.book?.id !== value.book?.id);
  if (view === 'settings') renderSettings();
  if (view !== 'reader') return;
  if (!previous) app.replaceChildren(toolbar, cleanBar, reader);
  const sameBook = previous?.book?.id === value.book?.id;
  const localPosition = lastPosition;
  appearance();
  if (!sameBook || !previous || previous.settings.continuous !== value.settings.continuous) {
    lastPosition = undefined;
    if (pendingJump) {
      const { index, fragment } = pendingJump;
      pendingJump = undefined;
      void load({ chapter: index, block: 0, offset: 0 }, fragment);
    } else void load((sameBook ? localPosition : value.position) ?? { chapter: 0, block: 0, offset: 0 });
  } else if (localPosition && ['clean', 'size', 'font', 'line', 'gap'].some(key =>
    previous.settings[key as keyof Settings] !== value.settings[key as keyof Settings])) {
    const host = chapterHost(localPosition.chapter);
    if (host) restore(host, localPosition, activeFragment);
  }
}

api.onSnapshot(receive);
api.onPage(direction => { if (view === 'reader') turn(direction, false); });
api.onJump((index, fragment) => {
  if (view !== 'reader') return;
  if (snapshot) void jump(index, fragment);
  else pendingJump = { index, fragment };
});
if (view === 'reader') {
  reader.addEventListener('scroll', () => {
    cancelAnimationFrame(idleFrame);
    idleFrame = requestAnimationFrame(() => { record(); void expand(); });
  });
  reader.addEventListener('wheel', event => {
    api.activity();
    activeFragment = undefined;
    if (!snapshot?.settings.continuous && snapshot?.settings.wheelPaging && event.deltaY) {
      event.preventDefault();
      if (performance.now() - lastWheel > 250) { lastWheel = performance.now(); turn(Math.sign(event.deltaY), true); }
    }
  }, { passive: false });
  window.addEventListener('keydown', event => {
    const keys: Record<string, number> = { ArrowLeft: -1, ArrowUp: -1, PageUp: -1,
      ArrowRight: 1, ArrowDown: 1, PageDown: 1 };
    if (keys[event.key] && !event.ctrlKey && !event.altKey && !event.metaKey) {
      event.preventDefault();
      activeFragment = undefined;
      turn(keys[event.key], true);
    }
  });
  window.addEventListener('contextmenu', event => {
    event.preventDefault();
    const menu = element('div');
    menu.className = 'reader-menu';
    document.querySelector('.reader-menu')?.remove();
    menu.style.left = Math.max(0, Math.min(event.clientX, innerWidth - 150)) + 'px';
    menu.style.top = Math.max(0, Math.min(event.clientY, innerHeight - 150)) + 'px';
    for (const [label, target] of [['书架', 'shelf'], ['目录', 'contents'], ['阅读设置', 'settings']] as const) {
      menu.append(button(label, () => { menu.remove(); return api.show(target); }));
    }
    menu.append(button('隐藏阅读窗', () => { menu.remove(); return api.hide('reader'); }));
    document.body.append(menu);
    window.addEventListener('pointerdown', click => {
      if (!menu.contains(click.target as Node)) menu.remove();
    }, { once: true });
  });
}
if (view === 'shelf') {
  document.addEventListener('dragover', event => event.preventDefault());
  document.addEventListener('drop', event => {
    event.preventDefault();
    const files = [...(event.dataTransfer?.files ?? [])];
    if (files.length) void importFiles(() => api.drop(files));
  });
}
void api.snapshot().then(receive);
