// ローカル専用サーバ(外部パッケージなし)。vaultフォルダ内の .md を読み書きする。
import http from 'node:http';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { rewriteLinks } from '../src/links.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VAULT = path.resolve(process.argv[2] || path.join(ROOT, 'vault'));
const PORT = Number(process.env.PORT) || 5173;
const IMG_EXT = /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i;
const IMG_MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp', avif: 'image/avif' };
const MAX_UPLOAD = 50 * 1024 * 1024;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };

const send = (res, code, body, type = 'application/json; charset=utf-8') => {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
};
const vaultPath = (rel) => {
  if (!rel || !rel.toLowerCase().endsWith('.md')) return null;
  const p = path.resolve(VAULT, rel);
  return p.startsWith(VAULT + path.sep) ? p : null;
};
const mtimeOf = async (p) => (await fs.stat(p)).mtimeMs;
const readBody = (req) => new Promise((ok, ng) => {
  const cs = []; let n = 0;
  req.on('data', (c) => { n += c.length; if (n > 20e6) { ng(new Error('too large')); req.destroy(); } else cs.push(c); });
  req.on('end', () => ok(Buffer.concat(cs).toString('utf8')));
  req.on('error', ng);
});
async function listMd(dir, base = '') {
  const out = [];
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.')) continue;
    const rel = base ? `${base}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await listMd(path.join(dir, e.name), rel)));
    else if (e.name.toLowerCase().endsWith('.md')) {
      const st = await fs.stat(path.join(dir, e.name));
      out.push({ path: rel, birth: st.birthtimeMs || st.ctimeMs, mtime: st.mtimeMs }); // birth=作成日時(リンク補完の並び順に使う)
    }
  }
  return out.sort((a, b) => a.path.localeCompare(b.path, 'ja'));
}

async function listDirs(dir, base = '') {
  const out = [];
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    if (!e.isDirectory() || e.name.startsWith('.')) continue;
    const rel = base ? `${base}/${e.name}` : e.name;
    out.push(rel, ...(await listDirs(path.join(dir, e.name), rel)));
  }
  return out.sort((a, b) => a.localeCompare(b, 'ja'));
}
const normRel = (s) => (s || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
const inVault = (rel) => {
  if (!rel) return null;
  const p = path.resolve(VAULT, rel);
  return p.startsWith(VAULT + path.sep) ? p : null;
};
async function writeAtomic(p, text) {
  const tmp = `${p}.tmp-${process.pid}`;
  await fs.writeFile(tmp, text, 'utf8');
  await fs.rename(tmp, p);
}
const exists = async (p) => { try { await fs.stat(p); return true; } catch { return false; } };

/** ファイル/フォルダのリネーム・移動。relink 指定時は、他ファイルの [[リンク]] も新しい名前に書き換える。 */
async function renamePath(res, url) {
  const from = normRel(url.searchParams.get('from')), to = normRel(url.searchParams.get('to'));
  const pf = inVault(from), pt = inVault(to);
  if (!pf || !pt) return send(res, 400, { error: 'bad path' });
  let st;
  try { st = await fs.stat(pf); } catch { return send(res, 404, { error: 'not found' }); }
  const isDir = st.isDirectory();
  if (!isDir && (!from.toLowerCase().endsWith('.md') || !to.toLowerCase().endsWith('.md'))) return send(res, 400, { error: 'only .md files' });
  if (isDir && `${to}/`.toLowerCase().startsWith(`${from}/`.toLowerCase())) return send(res, 400, { error: 'into itself' });
  if (from === to) return send(res, 200, { mapping: {}, updated: [] });
  const caseOnly = from.toLowerCase() === to.toLowerCase(); // 大文字小文字だけの変更(Windowsでは同じ名前に見える)
  if (!caseOnly && (await exists(pt))) return send(res, 409, { error: 'exists' });
  const oldFiles = (await listMd(VAULT)).map((f) => f.path);
  const mapping = {};
  if (isDir) oldFiles.filter((f) => f.startsWith(`${from}/`)).forEach((f) => { mapping[f] = to + f.slice(from.length); });
  else mapping[from] = to;
  const newFiles = oldFiles.map((f) => mapping[f] ?? f);
  const rewrites = []; // ディスクを触る前に、書き換え後の内容をすべて計算しておく
  if (url.searchParams.get('relink') !== '0') {
    for (const f of oldFiles) {
      const r = rewriteLinks(await fs.readFile(path.resolve(VAULT, f), 'utf8'), f, oldFiles, mapping, newFiles);
      if (r.count) rewrites.push({ path: mapping[f] ?? f, text: r.text });
    }
  }
  await fs.mkdir(path.dirname(pt), { recursive: true });
  await fs.rename(pf, pt);
  for (const w of rewrites) await writeAtomic(path.resolve(VAULT, w.path), w.text);
  return send(res, 200, { mapping, updated: rewrites.map((w) => w.path) });
}

const readBuf = (req, limit) => new Promise((ok, ng) => {
  const cs = []; let n = 0;
  req.on('data', (c) => { n += c.length; if (n > limit) { ng(new Error('too large')); req.destroy(); } else cs.push(c); });
  req.on('end', () => ok(Buffer.concat(cs)));
  req.on('error', ng);
});
/** 添付ファイルの保存先フォルダ(ボールト直下の .mindmap.json の "attachments"。既定は attachments)。 */
async function attachDir() {
  try {
    const c = JSON.parse(await fs.readFile(path.join(VAULT, '.mindmap.json'), 'utf8'));
    const d = normRel(c.attachments);
    if (d && inVault(d)) return d;
  } catch { /* 設定なし */ }
  return 'attachments';
}
const isFile = async (p) => { try { return (await fs.stat(p)).isFile(); } catch { return false; } };
async function findImageByName(dir, name, depth = 0) { // 名前だけで指定された画像を、ボールト内から探す(Obsidianの「最短パス」形式)
  if (depth > 8) return null;
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { const r = await findImageByName(p, name, depth + 1); if (r) return r; }
    else if (e.name.toLowerCase() === name.toLowerCase()) return p;
  }
  return null;
}

/** 画像を添付フォルダへ保存する。同名があれば -1, -2 … を付けて上書きしない。 */
async function uploadImage(req, res, url) {
  const raw = (url.searchParams.get('name') || '').split(/[\\/]/).pop().replace(/[:*?"<>|\u0000-\u001f]/g, '_').trim();
  if (!raw || !IMG_EXT.test(raw)) return send(res, 400, { error: 'only image files' });
  let body;
  try { body = await readBuf(req, MAX_UPLOAD); } catch { return send(res, 413, { error: 'too large' }); }
  if (!body.length) return send(res, 400, { error: 'empty' });
  const dir = await attachDir();
  await fs.mkdir(path.resolve(VAULT, dir), { recursive: true });
  const ext = path.extname(raw), stem = raw.slice(0, raw.length - ext.length);
  let name = raw, n = 1;
  while (await exists(path.resolve(VAULT, dir, name))) name = `${stem}-${n++}${ext}`;
  await fs.writeFile(path.resolve(VAULT, dir, name), body);
  return send(res, 200, { path: `${dir}/${name}` });
}

/** ![[画像]] の参照を、ボールト相対 → 参照元ファイルの隣 → 添付フォルダ → 名前検索 の順で解決して返す。 */
async function serveImage(res, url) {
  const ref = path.posix.normalize(normRel(url.searchParams.get('ref')));
  const from = normRel(url.searchParams.get('from'));
  if (!ref || ref.startsWith('..') || !IMG_EXT.test(ref)) return send(res, 404, { error: 'not found' });
  const cands = [ref];
  if (from.includes('/')) cands.push(path.posix.join(path.posix.dirname(from), ref));
  cands.push(`${await attachDir()}/${path.posix.basename(ref)}`);
  let found = null;
  for (const c of cands) { const p = inVault(c); if (p && (await isFile(p))) { found = p; break; } }
  if (!found) { try { found = await findImageByName(VAULT, path.posix.basename(ref)); } catch { /* なし */ } }
  if (!found) return send(res, 404, { error: 'not found' });
  const ext = path.extname(found).slice(1).toLowerCase();
  res.writeHead(200, { 'Content-Type': IMG_MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'" });
  return res.end(await fs.readFile(found));
}

/** OSの既定のファイルエクスプローラーで開く(ファイルなら選択状態で、フォルダならそのフォルダを開く)。 */
function openInExplorer(p, isDir) {
  if (process.env.MM_FAKE_OPEN) { // テスト用: 実際には開かず記録だけする
    return fs.appendFile(process.env.MM_FAKE_OPEN, `${JSON.stringify({ path: p, isDir })}\n`);
  }
  const [cmd, args] = process.platform === 'win32' ? ['explorer.exe', isDir ? [p] : ['/select,', p]]
    : process.platform === 'darwin' ? ['open', isDir ? [p] : ['-R', p]]
      : ['xdg-open', [isDir ? p : path.dirname(p)]];
  const c = spawn(cmd, args, { detached: true, stdio: 'ignore' });
  c.on('error', () => {});
  c.unref();
  return null;
}
async function revealPath(res, url) {
  let t = (url.searchParams.get('path') || '').trim();
  const from = normRel(url.searchParams.get('from'));
  if (!t) return send(res, 400, { error: 'bad path' });
  if (/^file:\/\//i.test(t)) { try { t = decodeURIComponent(new URL(t).pathname).replace(/^\/([A-Za-z]:)/, '$1'); } catch { /* そのまま */ } }
  let target;
  if (/^~[\\/]/.test(t) || t === '~') target = path.join(os.homedir(), t.slice(1));
  else if (path.isAbsolute(t) || /^[A-Za-z]:[\\/]/.test(t) || t.startsWith('\\\\')) target = t;
  else { // 相対パス: このMarkdownファイルのフォルダ → ボールト直下 の順に探す
    const bases = [from.includes('/') ? path.resolve(VAULT, path.dirname(from)) : VAULT, VAULT];
    target = bases.map((b) => path.resolve(b, t)).find((c) => { try { return !!fsSync.statSync(c); } catch { return false; } }) ?? path.resolve(bases[0], t);
  }
  let st = null;
  try { st = await fs.stat(target); } catch { /* なし */ }
  if (st) { await openInExplorer(target, st.isDirectory()); return send(res, 200, { ok: true, path: target }); }
  const parent = path.dirname(target);
  try { if (path.isAbsolute(parent) && (await fs.stat(parent)).isDirectory()) { await openInExplorer(parent, true); return send(res, 200, { ok: true, path: parent, note: 'parent' }); } } catch { /* なし */ }
  return send(res, 404, { error: 'not found', path: target });
}

/** ボールト内の全Markdownの内容を検索する(grep)。1行ずつ照合し、行番号と周辺の文字列を返す。 */
async function grepVault(res, url) {
  const q = url.searchParams.get('q') ?? '';
  if (!q) return send(res, 200, { matches: [], files: 0, truncated: false });
  const cs = url.searchParams.get('cs') === '1';
  let rx = null;
  if (url.searchParams.get('re') === '1') {
    try { rx = new RegExp(q, cs ? '' : 'i'); } catch (e) { return send(res, 400, { error: `正規表現が正しくありません: ${e.message}` }); }
  }
  const needle = cs ? q : q.toLowerCase();
  const MAX_MATCHES = 500, MAX_PER_FILE = 50, WINDOW = 200;
  const matches = [];
  let truncated = false, hitFiles = 0;
  for (const f of await listMd(VAULT)) {
    let text;
    try { text = await fs.readFile(path.resolve(VAULT, f.path), 'utf8'); } catch { continue; }
    const lines = text.split(/\r?\n/);
    let n = 0;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const idx = rx ? line.search(rx) : (cs ? line : line.toLowerCase()).indexOf(needle);
      if (idx < 0) continue;
      if (matches.length >= MAX_MATCHES || n >= MAX_PER_FILE) { truncated = true; break; }
      const start = Math.max(0, idx - 60); // 長い行は、一致箇所の周辺だけを返す
      matches.push({ path: f.path, line: i + 1, text: (start ? '…' : '') + line.slice(start, start + WINDOW) + (line.length > start + WINDOW ? '…' : '') });
      if (n++ === 0) hitFiles++;
    }
    if (matches.length >= MAX_MATCHES) { truncated = true; break; }
  }
  return send(res, 200, { matches, files: hitFiles, truncated });
}

async function api(req, res, url) {
  if (url.pathname === '/api/grep' && req.method === 'GET') return grepVault(res, url);
  if (url.pathname === '/api/img' && req.method === 'GET') return serveImage(res, url);
  if (url.pathname === '/api/upload' && req.method === 'POST') return uploadImage(req, res, url);
  if (url.pathname === '/api/reveal' && req.method === 'POST') return revealPath(res, url);
  if (url.pathname === '/api/tree') return send(res, 200, { files: await listMd(VAULT), folders: await listDirs(VAULT) });
  if (url.pathname === '/api/rename' && req.method === 'POST') return renamePath(res, url);
  if (url.pathname === '/api/mkdir' && req.method === 'POST') {
    const p = inVault(normRel(url.searchParams.get('path')));
    if (!p) return send(res, 400, { error: 'bad path' });
    if (await exists(p)) return send(res, 409, { error: 'exists' });
    await fs.mkdir(p, { recursive: true });
    return send(res, 200, { ok: true });
  }
  const rel = url.searchParams.get('path');
  if (url.pathname === '/api/files') return send(res, 200, await listMd(VAULT));
  const p = vaultPath(rel);
  if (!p) return send(res, 400, { error: 'bad path' });
  if (url.pathname === '/api/stat' && req.method === 'GET') {
    try { return send(res, 200, { mtime: await mtimeOf(p) }); } catch { return send(res, 404, { error: 'not found' }); }
  }
  if (url.pathname !== '/api/file') return send(res, 404, { error: 'not found' });
  if (req.method === 'GET') {
    try { return send(res, 200, { content: await fs.readFile(p, 'utf8'), mtime: await mtimeOf(p) }); }
    catch { return send(res, 404, { error: 'not found' }); }
  }
  if (req.method === 'PUT') {
    const body = await readBody(req);
    let cur = null;
    try { cur = await mtimeOf(p); } catch { /* new file */ }
    const base = req.headers['x-base-mtime'];
    if (cur !== null && req.headers['x-force'] !== '1' && (base === undefined || Number(base) !== cur)) {
      return send(res, 409, { error: 'conflict', mtime: cur });
    }
    await fs.mkdir(path.dirname(p), { recursive: true });
    const tmp = `${p}.tmp-${process.pid}`;
    await fs.writeFile(tmp, body, 'utf8');
    await fs.rename(tmp, p); // 書き込み途中の破損を防ぐ
    return send(res, 200, { mtime: await mtimeOf(p) });
  }
  return send(res, 405, { error: 'method' });
}

async function serveStatic(res, pathname) {
  const [dir, rest] = pathname.startsWith('/src/') ? [path.join(ROOT, 'src'), pathname.slice(5)]
    : [path.join(ROOT, 'public'), pathname === '/' ? 'index.html' : pathname.slice(1)];
  const p = path.resolve(dir, rest);
  if (!p.startsWith(dir + path.sep)) return send(res, 403, 'forbidden', 'text/plain');
  try { send(res, 200, await fs.readFile(p), MIME[path.extname(p)] || 'application/octet-stream'); }
  catch { send(res, 404, 'not found', 'text/plain'); }
}

http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    // DNS rebinding 対策: 想定外の Host は拒否する
    if (![`127.0.0.1:${PORT}`, `localhost:${PORT}`].includes(req.headers.host)) return send(res, 403, { error: 'bad host' });
    if (url.pathname.startsWith('/api/') && req.method !== 'GET') {
      // 他のウェブページからの勝手な更新(CSRF)対策: 更新系は専用ヘッダー必須(ヘッダー付きは他サイトからは送れない)
      if (req.headers['x-mm-req'] !== '1') return send(res, 403, { error: 'missing header' });
      if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) return send(res, 403, { error: 'bad origin' });
    }
    if (url.pathname.startsWith('/api/')) await api(req, res, url);
    else await serveStatic(res, decodeURIComponent(url.pathname));
  } catch (e) { send(res, 500, { error: String(e.message || e) }); }
}).listen(PORT, '127.0.0.1', async () => {
  await fs.mkdir(VAULT, { recursive: true });
  if (!(await listMd(VAULT)).length) {
    await fs.writeFile(path.join(VAULT, 'sample.md'),
      '---\ntype: mindmap\n---\n# マインドマップ\n## 操作\n### Tab で子ノード\n### Enter で兄弟ノード\n## リンク\n### [[sample2]]\n', 'utf8');
  }
  console.log(`vault : ${VAULT}\nopen  : http://127.0.0.1:${PORT}/`);
});
