import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let proc, base, vault;
const freePort = () => new Promise((ok) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); }); });
const api = (p, init) => fetch(`${base}${p}`, init);
const w = (rel, body) => fs.mkdir(path.dirname(path.join(vault, rel)), { recursive: true }).then(() => fs.writeFile(path.join(vault, rel), body, 'utf8'));
const r = (rel) => fs.readFile(path.join(vault, rel), 'utf8');

before(async () => {
  vault = await fs.mkdtemp(path.join(os.tmpdir(), 'mmvault-'));
  await w('A.md', '# A\n## [[ポンプ]]\n## [[設備/バルブ]]\n');
  await w('ポンプ.md', '# ポンプ\n');
  await w('設備/バルブ.md', '# バルブ\n');
  await fs.mkdir(path.join(vault, '空フォルダ'));
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  proc = spawn(process.execPath, [path.join(ROOT, 'server/server.js'), vault], { env: { ...process.env, PORT: String(port) } });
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
