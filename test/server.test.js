import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let proc, base, vault, openLog;
const freePort = () => new Promise((ok) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); }); });
const api = (p, init = {}) => fetch(`${base}${p}`, { ...init, headers: { 'x-mm-req': '1', ...(init.headers || {}) } });
const w = (rel, body) => fs.mkdir(path.dirname(path.join(vault, rel)), { recursive: true }).then(() => fs.writeFile(path.join(vault, rel), body, 'utf8'));
const r = (rel) => fs.readFile(path.join(vault, rel), 'utf8');

before(async () => {
  vault = await fs.mkdtemp(path.join(os.tmpdir(), 'mmvault-'));
  openLog = path.join(os.tmpdir(), `mmopen-${process.pid}.log`);
  await fs.rm(openLog, { force: true });
  await w('A.md', '# A\n## [[ポンプ]]\n## [[設備/バルブ]]\n');
  await w('ポンプ.md', '# ポンプ\n');
  await w('設備/バルブ.md', '# バルブ\n');
  await fs.mkdir(path.join(vault, '空フォルダ'));
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  proc = spawn(process.execPath, [path.join(ROOT, 'server/server.js'), vault], { env: { ...process.env, PORT: String(port), MM_FAKE_OPEN: openLog } });
  await new Promise((ok, ng) => { proc.stdout.on('data', (d) => { if (String(d).includes('open')) ok(); }); proc.on('error', ng); setTimeout(() => ng(new Error('server start timeout')), 5000); });
});
after(async () => { proc?.kill(); await fs.rm(vault, { recursive: true, force: true }); });

test('/api/tree: ファイル(作成日時つき)と空フォルダを含むフォルダ一覧を返す', async () => {
  const t = await (await api('/api/tree')).json();
  assert.deepEqual(t.files.map((f) => f.path).sort(), ['A.md', 'ポンプ.md', '設備/バルブ.md'].sort());
  assert.ok(t.files.every((f) => f.birth > 0 && f.mtime > 0));
  assert.deepEqual(t.folders.sort(), ['設備', '空フォルダ'].sort());
});

test('フォルダ作成: 作成でき、同名は409、ボールト外は400', async () => {
  assert.equal((await api('/api/mkdir?path=' + encodeURIComponent('新/子'), { method: 'POST' })).status, 200);
  assert.equal((await api('/api/mkdir?path=' + encodeURIComponent('新'), { method: 'POST' })).status, 409);
  assert.equal((await api('/api/mkdir?path=' + encodeURIComponent('../外'), { method: 'POST' })).status, 400);
  assert.ok((await (await api('/api/tree')).json()).folders.includes('新/子'));
});

test('ファイルのリネーム: 他ファイルのリンクも書き換わる(別名つき)', async () => {
  const res = await api(`/api/rename?from=${encodeURIComponent('ポンプ.md')}&to=${encodeURIComponent('ポンプ装置.md')}`, { method: 'POST' });
  const j = await res.json();
  assert.equal(res.status, 200);
  assert.deepEqual(j.mapping, { 'ポンプ.md': 'ポンプ装置.md' });
  assert.deepEqual(j.updated, ['A.md']);
  assert.equal(await r('A.md'), '# A\n## [[ポンプ装置]]\n## [[設備/バルブ]]\n');
  await assert.rejects(r('ポンプ.md'));
});

test('ファイルの移動(フォルダへ): パス形式のリンクが更新され、名前形式は変わらない', async () => {
  await w('B.md', '# B\n## [[バルブ]] と [[設備/バルブ|別名]]\n');
  const res = await api(`/api/rename?from=${encodeURIComponent('設備/バルブ.md')}&to=${encodeURIComponent('保全/バルブ.md')}`, { method: 'POST' });
  assert.equal(res.status, 200);
  assert.equal(await r('B.md'), '# B\n## [[バルブ]] と [[保全/バルブ|別名]]\n');
  assert.equal(await r('A.md'), '# A\n## [[ポンプ装置]]\n## [[保全/バルブ]]\n');
  assert.equal((await r('保全/バルブ.md')), '# バルブ\n');
});

test('フォルダのリネーム: 中のファイルすべてが移り、リンクが更新される', async () => {
  const res = await api(`/api/rename?from=${encodeURIComponent('保全')}&to=${encodeURIComponent('メンテ')}`, { method: 'POST' });
  const j = await res.json();
  assert.equal(res.status, 200);
  assert.deepEqual(j.mapping, { '保全/バルブ.md': 'メンテ/バルブ.md' });
  assert.equal(await r('A.md'), '# A\n## [[ポンプ装置]]\n## [[メンテ/バルブ]]\n');
  assert.equal(await r('メンテ/バルブ.md'), '# バルブ\n');
});

test('リネームの拒否: 既存名は409、存在しない元は404、.md以外・自分自身の中・ボールト外は400', async () => {
  const q = (f, t) => api(`/api/rename?from=${encodeURIComponent(f)}&to=${encodeURIComponent(t)}`, { method: 'POST' });
  assert.equal((await q('A.md', 'B.md')).status, 409);
  assert.equal((await q('なし.md', 'C.md')).status, 404);
  assert.equal((await q('A.md', 'A.txt')).status, 400);
  assert.equal((await q('メンテ', 'メンテ/中')).status, 400);
  assert.equal((await q('A.md', '../外.md')).status, 400);
  assert.equal(await r('A.md') !== '', true);
});

test('relink=0 ならリンクは書き換えない', async () => {
  await w('C.md', '# C\n## [[ポンプ装置]]\n');
  await api(`/api/rename?from=${encodeURIComponent('ポンプ装置.md')}&to=${encodeURIComponent('ポンプ2.md')}&relink=0`, { method: 'POST' });
  assert.equal(await r('C.md'), '# C\n## [[ポンプ装置]]\n');
});

/* ---------------- 安全対策 ---------------- */
const rawReq = (method, p, headers = {}) => new Promise((ok, ng) => {
  const u = new URL(base);
  const r = http.request({ host: u.hostname, port: u.port, path: p, method, headers }, (res) => { res.resume(); res.on('end', () => ok(res.statusCode)); });
  r.on('error', ng); r.end();
});
test('更新系APIは専用ヘッダーが無いと拒否される(他サイトからの勝手な更新を防ぐ)。GETは可', async () => {
  const u = new URL(base);
  const q = '/api/mkdir?path=' + encodeURIComponent('csrf');
  assert.equal(await rawReq('POST', q, { Host: u.host }), 403);
  assert.equal(await rawReq('POST', q, { Host: u.host, 'x-mm-req': '1', Origin: 'http://evil.example' }), 403);
  assert.equal(await rawReq('GET', '/api/tree', { Host: u.host }), 200);
  assert.equal(await rawReq('POST', q, { Host: u.host, 'x-mm-req': '1' }), 200);
});
test('想定外の Host は拒否される(DNS rebinding 対策)', async () => {
  assert.equal(await rawReq('GET', '/api/tree', { Host: 'evil.example' }), 403);
});

/* ---------------- 画像の保存・配信 ---------------- */
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const up = (name, body = PNG) => api(`/api/upload?name=${encodeURIComponent(name)}`, { method: 'POST', body });
test('画像のアップロード: 添付フォルダに保存、同名は連番、画像以外・空・パス区切りは安全に処理', async () => {
  const a = await (await up('pump.png')).json();
  assert.equal(a.path, 'attachments/pump.png');
  assert.equal((await fs.readFile(path.join(vault, a.path))).equals(PNG), true);
  assert.equal((await (await up('pump.png')).json()).path, 'attachments/pump-1.png');
  assert.equal((await (await up('pump.png')).json()).path, 'attachments/pump-2.png');
  assert.equal((await up('memo.txt')).status, 400);
  assert.equal((await up('x.png', Buffer.alloc(0))).status, 400);
  assert.equal((await (await up('../../evil.png')).json()).path, 'attachments/evil.png'); // ディレクトリ部分は捨てる
  assert.equal((await (await up('a:b?.png')).json()).path, 'attachments/a_b_.png');
});
test('保存先フォルダは .mindmap.json で変更できる', async () => {
  await w('.mindmap.json', JSON.stringify({ attachments: '画像/添付' }));
  assert.equal((await (await up('c.png')).json()).path, '画像/添付/c.png');
  await w('.mindmap.json', JSON.stringify({ attachments: '../外' }));  // ボールト外は無視して既定に戻る
  assert.equal((await (await up('d.png')).json()).path, 'attachments/d.png');
  await fs.rm(path.join(vault, '.mindmap.json'));
});
test('画像の配信: ボールト相対・参照元の隣・添付フォルダ・名前だけの指定を解決。範囲外は404', async () => {
  await fs.mkdir(path.join(vault, '資料/図'), { recursive: true });
  await fs.writeFile(path.join(vault, '資料/図/near.png'), PNG);
  await fs.writeFile(path.join(vault, 'attachments/svg.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  const get = (ref, from = '') => api(`/api/img?ref=${encodeURIComponent(ref)}&from=${encodeURIComponent(from)}`);
  let r = await get('attachments/pump.png');
  assert.equal(r.status, 200); assert.equal(r.headers.get('content-type'), 'image/png');
  assert.equal(Buffer.from(await r.arrayBuffer()).equals(PNG), true);
  assert.equal((await get('図/near.png', '資料/メモ.md')).status, 200);   // 参照元ファイルの隣
  assert.equal((await get('pump.png')).status, 200);                       // 添付フォルダ
  assert.equal((await get('near.png')).status, 200);                       // 名前だけ(全体から検索)
  assert.equal((await get('PUMP.PNG')).status, 200);                       // 大文字小文字は区別しない
  r = await get('attachments/svg.svg');
  assert.match(r.headers.get('content-security-policy'), /sandbox/);       // SVG内のスクリプトを実行させない
  assert.equal((await get('../../etc/passwd.png')).status, 404);
  assert.equal((await get('A.md')).status, 404);                           // 画像以外は返さない
  assert.equal((await get('none.png')).status, 404);
});

/* ---------------- パスをエクスプローラーで開く ---------------- */
const opened = async () => (await fs.readFile(openLog, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const reveal = (p, from = '') => api(`/api/reveal?path=${encodeURIComponent(p)}&from=${encodeURIComponent(from)}`, { method: 'POST' });
test('パスを開く: 絶対パス(ファイルは選択、フォルダはそのフォルダ)、ボールト内の相対パス', async () => {
  await fs.rm(openLog, { force: true });
  assert.equal((await reveal(path.join(vault, 'A.md'))).status, 200);
  assert.equal((await reveal(path.join(vault, '設備'))).status, 200);
  assert.equal((await reveal('./図/near.png', '資料/メモ.md')).status, 200);   // 参照元ファイルのフォルダ基準
  assert.equal((await reveal('資料/図/near.png', '設備/x.md')).status, 200);    // 無ければボールト直下基準
  assert.equal((await reveal(`file://${path.join(vault, 'A.md')}`)).status, 200);
  const log = await opened();
  assert.deepEqual(log.map((l) => [path.relative(vault, l.path), l.isDir]), [['A.md', false], ['設備', true], [path.join('資料', '図', 'near.png'), false], [path.join('資料', '図', 'near.png'), false], ['A.md', false]]);
});
test('パスを開く: 無いファイルは親フォルダを開く / 親も無ければ404 / 空は400', async () => {
  await fs.rm(openLog, { force: true });
  const r = await reveal(path.join(vault, '設備', '存在しない.xlsx'));
  assert.equal(r.status, 200); assert.equal((await r.json()).note, 'parent');
  assert.deepEqual((await opened()).map((l) => [path.relative(vault, l.path), l.isDir]), [['設備', true]]);
  assert.equal((await reveal(path.join(vault, '無い', '無い', 'x.txt'))).status, 404);
  assert.equal((await reveal('')).status, 400);
});

test('他のOS形式のパス(例: LinuxでのC:\\…)は、実行場所のフォルダを開いたりせず404になる', async () => {
  if (process.platform === 'win32') return;
  await fs.rm(openLog, { force: true });
  assert.equal((await reveal('C:\\Docs\\仕様書.pdf')).status, 404);
  assert.deepEqual(await opened(), []);
});

/* ---------------- 内容検索(grep) ---------------- */
test('内容検索: 大文字小文字を区別せず部分一致、行番号つき。結果はファイルごとに返る', async () => {
  await w('検索/a.md', '# 見出し\nポンプの Cavitation 対策\n本文\n別の cavitation 行\n');
  await w('検索/b.md', '---\ntype: mindmap\n---\n# b\n## CAVITATION メモ\n');
  const r = await (await api('/api/grep?q=' + encodeURIComponent('cavitation'))).json();
  const got = r.matches.filter((m) => m.path.startsWith('検索/')).map((m) => [m.path, m.line]);
  assert.deepEqual(got, [['検索/a.md', 2], ['検索/a.md', 4], ['検索/b.md', 5]]);
  assert.equal(r.truncated, false);
  const cs = await (await api('/api/grep?cs=1&q=' + encodeURIComponent('cavitation'))).json();
  assert.deepEqual(cs.matches.filter((m) => m.path.startsWith('検索/')).map((m) => [m.path, m.line]), [['検索/a.md', 4]]);
});
test('内容検索: 正規表現・不正な正規表現は400・空の検索語は結果なし', async () => {
  const q = (s, extra = '') => api(`/api/grep?re=1${extra}&q=${encodeURIComponent(s)}`);
  const r = await (await q('^## .*メモ$')).json();
  assert.ok(r.matches.some((m) => m.path === '検索/b.md' && m.line === 5));
  assert.equal((await q('(')).status, 400);
  assert.deepEqual(await (await api('/api/grep?q=')).json(), { matches: [], files: 0, truncated: false });
});
test('内容検索: 長い行は一致箇所の周辺だけ返し、件数が多いときは打ち切りを知らせる', async () => {
  await w('検索/long.md', `# 長い\n${'あ'.repeat(300)}目印${'い'.repeat(300)}\n`);
  const r = await (await api('/api/grep?q=' + encodeURIComponent('目印'))).json();
  const m = r.matches.find((x) => x.path === '検索/long.md');
  assert.ok(m.text.includes('目印') && m.text.length <= 205 && m.text.startsWith('…') && m.text.endsWith('…'));
  await w('検索/many.md', '# m\n' + Array.from({ length: 80 }, (_, i) => `同じ語 ${i}`).join('\n') + '\n');
  const t = await (await api('/api/grep?q=' + encodeURIComponent('同じ語'))).json();
  assert.equal(t.matches.filter((x) => x.path === '検索/many.md').length, 50); // 1ファイルあたり最大50件
  assert.equal(t.truncated, true);
});
