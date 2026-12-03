const assert = require('node:assert/strict');
const { mkdtemp, writeFile, readFile, readdir, rm, mkdir, truncate } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const { crc32 } = require('node:zlib');
const { decode, importBook } = require('../build/importer.js');

async function workspace(t) {
  const root = await mkdtemp(join(tmpdir(), 'folio-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const library = join(root, 'Books');
  await mkdir(library);
  return { root, library };
}

function archive(entries) {
  const files = [];
  const directory = [];
  let offset = 0;
  for (const [path, text] of Object.entries(entries)) {
    const name = Buffer.from(path);
    const data = Buffer.from(text);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x800, 6);
    header.writeUInt32LE(crc32(data), 14);
    header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50);
    entry.writeUInt16LE(20, 4);
    header.copy(entry, 6, 4, 30);
    entry.writeUInt32LE(offset, 42);
    files.push(header, name, data);
    directory.push(entry, name);
    offset += header.length + name.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(Object.keys(entries).length, 8);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(directory.reduce((size, entry) => size + entry.length, 0), 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...files, ...directory, end]);
}

const container = { 'META-INF/container.xml': '<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>' };
const spine = '<itemref idref="two"/><itemref idref="one"/>';
const manifest = '<item id="one" href="one.xhtml" media-type="application/xhtml+xml"/>' +
  '<item id="two" href="two.xhtml" media-type="application/xhtml+xml"/>';
const book = extra => ({
  ...container,
  'OPS/book.opf': '<package><metadata><title>小说</title></metadata><manifest>' + manifest + extra +
    '</manifest><spine toc="ncx">' + spine + '</spine></package>',
  'OPS/one.xhtml': '<html><body><p id="end">结束</p></body></html>',
  'OPS/two.xhtml': '<html><body><p>开始</p></body></html>'
});

test('decodes UTF-8, BOM UTF-16 and GB18030', () => {
  assert.equal(decode(Buffer.from('小说')), '小说');
  assert.equal(decode(Buffer.from('\ufeff小说', 'utf16le')), '小说');
  assert.equal(decode(Buffer.from([0xfe, 0xff, 0x5c, 0x0f, 0x8b, 0xf4])), '小说');
  assert.equal(decode(Buffer.from([0xd6, 0xd0, 0xce, 0xc4])), '中文');
});

test('imports and deduplicates TXT with chapter detection and escaped text', async t => {
  const { root, library } = await workspace(t);
  const source = join(root, 'novel.txt');
  const copy = join(root, 'copy.txt');
  const text = '第一章 开始\n<内容>&\nChapter 2\n结束';
  await writeFile(source, text);
  await writeFile(copy, text);
  const result = await importBook(source, library);
  assert.deepEqual(result.chapters.map(chapter => chapter.title), ['第一章 开始', 'Chapter 2']);
  assert.match(await readFile(join(library, result.id, 'content', result.chapters[0].path), 'utf8'), /&lt;内容&gt;&amp;/);
  assert.deepEqual(await importBook(copy, library), result);
  assert.deepEqual(await readdir(library), [result.id]);
});

test('EPUB follows spine order and resolves EPUB 3 and NCX fragments', async t => {
  const { root, library } = await workspace(t);
  const source = join(root, 'novel.epub');
  await writeFile(source, archive({
    ...book('<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>'),
    'OPS/nav.xhtml': '<html xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="one.xhtml#end">结束</a></li></ol></nav></body></html>'
  }));
  const first = await importBook(source, library);
  assert.deepEqual(first.chapters.map(chapter => chapter.path), ['OPS/two.xhtml', 'OPS/one.xhtml']);
  assert.deepEqual(first.contents, [{ path: 'OPS/one.xhtml', title: '结束', fragment: 'end' }]);
  await writeFile(source, archive({
    ...book('<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>'),
    'OPS/toc.ncx': '<ncx><navMap><navPoint><navLabel><text>结束</text></navLabel><content src="one.xhtml#end"/></navPoint></navMap></ncx>'
  }));
  assert.deepEqual((await importBook(source, library)).contents, first.contents);
});

test('rejects oversized files and invalid archives without leaving staged data', async t => {
  const { root, library } = await workspace(t);
  const txt = join(root, 'oversized.txt');
  await writeFile(txt, '');
  await truncate(txt, 128 * 1024 * 1024 + 1);
  await assert.rejects(importBook(txt, library), /大小限制/);
  const epub = join(root, 'invalid.epub');
  for (const entries of [{ ...container, '../escape': 'x' }, { ...container, 'OPS/CON.txt': 'x' }, container]) {
    await writeFile(epub, archive(entries));
    await assert.rejects(importBook(epub, library));
    assert.deepEqual(await readdir(library), []);
  }
});
