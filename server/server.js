// ローカル専用サーバ(外部パッケージなし)。vaultフォルダ内の .md を読み書きする。
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VAULT = path.resolve(process.argv[2] || path.join(ROOT, 'vault'));
const PORT = Number(process.env.PORT) || 5173;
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

async function api(req, res, url) {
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
