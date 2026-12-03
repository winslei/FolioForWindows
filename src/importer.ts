import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join, posix } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import { SaxesParser } from 'saxes';
import * as zip from 'yauzl';
import type { Book, Chapter } from './model';

const MiB = 1024 * 1024;
const oversized = '书籍或解压后的内容超过导入大小限制。';
const damaged = '书籍文件损坏或缺少必要的内容。';

interface Element {
  name: string;
  attributes: Record<string, string>;
  children: Element[];
  text: string;
}

function parseXML(source: string) {
  const root: Element = { name: '', attributes: {}, children: [], text: '' };
  const stack = [root];
  const parser = new SaxesParser({ xmlns: true });
  parser.on('opentag', tag => {
    const element: Element = {
      name: tag.local, attributes: Object.fromEntries(Object.values(tag.attributes)
        .map(attribute => [attribute.local, attribute.value])), children: [], text: ''
    };
    stack.at(-1)!.children.push(element);
    stack.push(element);
  });
  parser.on('closetag', () => {
    const element = stack.pop()!;
    stack.at(-1)!.text += element.text;
  });
  parser.on('text', value => { stack.at(-1)!.text += value; });
  parser.on('cdata', value => { stack.at(-1)!.text += value; });
  parser.write(source).close();
  return root.children[0];
}

function* find(element: Element, name: string): Iterable<Element> {
  if (element.name === name) yield element;
  for (const child of element.children) yield* find(child, name);
}

function safePath(path: string) {
  return path.split('/').every(part => part && part !== '.' && part !== '..' &&
    !/[\\:<>|" ?*\x00-\x1f]/.test(part.replaceAll(' ', '')) &&
    !/[ .]$/.test(part) && !/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part));
}

function resolve(base: string, href: string, entries: Set<string>, title: string): Chapter | undefined {
  try {
    const [pathname, fragment] = href.split('#', 2);
    if (pathname.startsWith('/') || pathname.includes(':')) return;
    const path = pathname ? posix.normalize(posix.join(posix.dirname(base), decodeURIComponent(pathname))) : base;
    if (entries.has(path)) return { path, title, fragment: fragment && decodeURIComponent(fragment) };
  } catch { return; }
}

interface AsyncArchive extends zip.ZipFile {
  eachEntry(): AsyncIterable<zip.Entry>;
  openReadStreamPromise(entry: zip.Entry): Promise<Readable>;
}

async function unpack(source: string, directory: string) {
  const archive = await new Promise<AsyncArchive>((resolve, reject) => {
    zip.open(source, { lazyEntries: true, strictFileNames: true }, (error, file) => {
      if (error) reject(error); else resolve(file as AsyncArchive);
    });
  });
  const entries = new Set<string>();
  const seen = new Set<string>();
  let total = 0;
  try {
    for await (const entry of archive.eachEntry()) {
      if (entry.fileName.endsWith('/')) continue;
      const path = entry.fileName;
      const folded = path.toLowerCase();
      if (!safePath(path) || seen.has(folded)) throw new Error(damaged);
      if (entry.isEncrypted()) throw new Error('这本 EPUB 含有加密资源。');
      if (entry.uncompressedSize > 32 * MiB || total + entry.uncompressedSize > 384 * MiB) {
        throw new Error(oversized);
      }
      seen.add(folded);
      entries.add(path);
      const output = join(directory, path);
      await mkdir(dirname(output), { recursive: true });
      let size = 0;
      const limit = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          size += chunk.length;
          total += chunk.length;
          callback(size > 32 * MiB || total > 384 * MiB ? new Error(oversized) : null, chunk);
        }
      });
      await pipeline(await archive.openReadStreamPromise(entry), limit, createWriteStream(output, { flags: 'wx' }));
    }
  } finally {
    archive.close();
  }
  return entries;
}

async function epub(source: string, root: string, fallback: string): Promise<Omit<Book, 'id'>> {
  const entries = await unpack(source, root);
  const xml = async (path: string) => parseXML(decode(await readFile(join(root, path))));
  if (entries.has('META-INF/encryption.xml')) {
    const methods = [...find(await xml('META-INF/encryption.xml'), 'EncryptionMethod')];
    const fonts = ['http://www.idpf.org/2008/embedding', 'http://ns.adobe.com/pdf/enc#RC'];
    if (methods.some(method => !fonts.includes(method.attributes.Algorithm))) {
      throw new Error('这本 EPUB 含有 DRM 或加密资源。');
    }
  }
  const container = await xml('META-INF/container.xml');
  const opfPath = [...find(container, 'rootfile')][0]?.attributes['full-path'];
  if (!opfPath || !entries.has(opfPath)) throw new Error(damaged);
  const opf = await xml(opfPath);
  const title = [...find(opf, 'title')][0]?.text.trim() || fallback;
  const items = new Map([...find(opf, 'item')].map(item => [item.attributes.id, item.attributes]));
  const spine = [...find(opf, 'spine')][0];
  if (!spine) throw new Error(damaged);
  const chapters: Chapter[] = [];
  for (const ref of find(spine, 'itemref')) {
    const item = items.get(ref.attributes.idref);
    if (item && ['application/xhtml+xml', 'text/html'].includes(item['media-type'])) {
      const chapter = resolve(opfPath, item.href, entries, `第 ${chapters.length + 1} 节`);
      if (chapter) chapters.push(chapter);
    }
  }
  if (!chapters.length) throw new Error(damaged);
  const contents: Chapter[] = [];
  const navigation = [...items.values()].find(item => item.properties?.split(/\s+/).includes('nav'));
  const nav = navigation && resolve(opfPath, navigation.href, entries, '');
  if (nav) {
    const sections = [...find(await xml(nav.path), 'nav')];
    const toc = sections.find(section => section.attributes.type?.split(/\s+/).includes('toc'));
    if (toc) for (const link of find(toc, 'a')) {
      const entry = resolve(nav.path, link.attributes.href ?? '', entries, link.text.trim());
      if (entry && chapters.some(chapter => chapter.path === entry.path)) contents.push(entry);
    }
  }
  const ncx = items.get(spine.attributes.toc) ?? [...items.values()].find(item => item['media-type'] === 'application/x-dtbncx+xml');
  const ncxFile = ncx && resolve(opfPath, ncx.href, entries, '');
  if (!contents.length && ncxFile) for (const point of find(await xml(ncxFile.path), 'navPoint')) {
    const href = point.children.find(child => child.name === 'content')?.attributes.src;
    const label = point.children.find(child => child.name === 'navLabel')?.text.trim();
    const entry = href && resolve(ncxFile.path, href, entries, label || title);
    if (entry && chapters.some(chapter => chapter.path === entry.path)) contents.push(entry);
  }
  for (const chapter of chapters) {
    chapter.title = contents.find(entry => entry.path === chapter.path)?.title || chapter.title;
  }
  return { title, chapters, contents: contents.length ? contents : chapters };
}

export function decode(bytes: Uint8Array) {
  const encoding = bytes[0] === 255 && bytes[1] === 254 ? 'utf-16le' :
    bytes[0] === 254 && bytes[1] === 255 ? 'utf-16be' : 'utf-8';
  try { return new TextDecoder(encoding, { fatal: true }).decode(bytes); }
  catch {
    if (encoding === 'utf-8') {
      try { return new TextDecoder('gb18030', { fatal: true }).decode(bytes); }
      catch { /* report unsupported encoding below */ }
    }
    throw new Error('无法识别文本编码。支持 UTF-8、带 BOM 的 UTF-16 和 GB18030。');
  }
}

export async function textBook(bytes: Uint8Array, title: string, root: string): Promise<Omit<Book, 'id'>> {
  const content = decode(bytes);
  if (content.includes('\0')) throw new Error('无法识别 TXT 编码。');
  if (!content.trim()) throw new Error('这本书没有可阅读的内容。');
  const chapters: Chapter[] = [];
  const heading = /^\s*(第[零〇一二三四五六七八九十百千万兩两0-9]+[章节節卷回部篇]|序章|楔子|尾[声聲]|番外|chapter\s+\d+)/i;
  let paragraphs: string[] = [];
  let chapterTitle = title;
  let length = 0;
  await mkdir(join(root, 'text'));
  async function flush() {
    if (!paragraphs.length) return;
    const path = `text/${chapters.length}.html`;
    await writeFile(join(root, path), '<!doctype html><meta charset="utf-8"><body>' + paragraphs.join('') + '</body>');
    chapters.push({ title: chapterTitle, path });
    paragraphs = [];
    length = 0;
  }
  for (const line of content.split(/\r\n|[\r\n\u2028\u2029]/)) {
    if (line.length < 100 && heading.test(line)) {
      await flush();
      chapterTitle = line.trim();
    }
    let start = 0;
    do {
      if (length >= 32_000) {
        await flush();
        chapterTitle = `${title} · ${chapters.length + 1}`;
      }
      let end = Math.min(line.length, start + 32_000 - length);
      if (end < line.length && /[\uDC00-\uDFFF]/.test(line[end])) end++;
      const piece = line.slice(start, end) || ' ';
      paragraphs.push('<p>' + piece.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;') + '</p>');
      length += piece.length;
      start = end;
    } while (start < line.length);
  }
  await flush();
  return { title, chapters, contents: chapters };
}

export async function importBook(source: string, library: string): Promise<Book> {
  const extension = extname(source).toLowerCase();
  if (extension !== '.txt' && extension !== '.epub') throw new Error('请选择 TXT 或 EPUB 文件。');
  const metadata = await stat(source);
  if (!metadata.isFile()) throw new Error('请选择书籍文件。');
  if (metadata.size > 128 * MiB) throw new Error(oversized);
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of createReadStream(source)) {
    length += chunk.length;
    if (length > 128 * MiB) throw new Error(oversized);
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks, length);
  const id = createHash('sha256').update(bytes).digest('hex');
  const destination = join(library, id);
  try { return JSON.parse(await readFile(join(destination, 'book.json'), 'utf8')); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  const stage = await mkdtemp(join(library, '.import-'));
  try {
    const original = join(stage, 'original' + extension);
    const root = join(stage, 'content');
    await mkdir(root);
    await writeFile(original, bytes);
    const title = basename(source, extname(source));
    let publication: Omit<Book, 'id'>;
    try {
      publication = extension === '.txt' ? await textBook(bytes, title, root) : await epub(original, root, title);
    } catch (error) {
      if (extension === '.epub' && error instanceof Error && !/[\u4e00-\u9fff]/.test(error.message)) {
        throw new Error(damaged, { cause: error });
      }
      throw error;
    }
    const book = { id, ...publication };
    await writeFile(join(stage, 'book.json'), JSON.stringify(book));
    await rename(stage, destination);
    return book;
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

if (!isMainThread && parentPort) {
  const port = parentPort;
  importBook(workerData.source, workerData.library)
    .then(book => port.postMessage({ book }), error => port.postMessage({ error: error.message }));
}
