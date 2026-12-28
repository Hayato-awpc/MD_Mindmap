import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveLink, firstLink, pagePathFor, rewriteLinks, linkTextFor } from '../src/links.js';

const FILES = ['設備保全.md', '分析手法.md', '設備保全/ポンプ.md', '設備保全/バルブ.md', 'archive/ポンプ.md', 'docs/a/メモ.md', 'docs/b/メモ.md'];

test('完全一致(パス・拡張子あり/なし)', () => {
  assert.equal(resolveLink('設備保全', FILES).path, '設備保全.md');
  assert.equal(resolveLink('設備保全.md', FILES).path, '設備保全.md');
  assert.equal(resolveLink('設備保全/ポンプ', FILES).path, '設備保全/ポンプ.md');
  assert.equal(resolveLink('設備保全', FILES).ambiguous, false);
});

test('ファイル名だけの指定はフォルダを問わず見つかり、重複は曖昧と判定される', () => {
  const r = resolveLink('バルブ', FILES);
  assert.equal(r.path, '設備保全/バルブ.md');
  assert.equal(r.ambiguous, false);
  const d = resolveLink('ポンプ', FILES);
  assert.equal(d.ambiguous, true);
  assert.deepEqual(d.candidates.sort(), ['archive/ポンプ.md', '設備保全/ポンプ.md']);
});

test('重複時は リンク元と同じフォルダ → パスが短い → 名前順', () => {
  assert.equal(resolveLink('ポンプ', FILES, '設備保全.md').path, '設備保全/ポンプ.md'); // 同じフォルダに無い → パスが短い方
  assert.equal(resolveLink('ポンプ', FILES, '設備保全/バルブ.md').path, '設備保全/ポンプ.md'); // 同じフォルダ優先
  assert.equal(resolveLink('メモ', FILES, 'docs/b/x.md').path, 'docs/b/メモ.md');
  assert.equal(resolveLink('メモ', FILES, '').path, 'docs/a/メモ.md');
});

test('大文字小文字の違い・前後の空白・バックスラッシュを許容、未作成は null', () => {
  assert.equal(resolveLink('  ABC ', ['abc.md']).path, 'abc.md');
  assert.equal(resolveLink('設備保全\\ポンプ', FILES).path, '設備保全/ポンプ.md');
  assert.equal(resolveLink('存在しない', FILES), null);
  assert.equal(resolveLink('', FILES), null);
});

test('完全一致が部分一致より優先される', () => {
  assert.equal(resolveLink('ポンプ', ['ポンプ.md', 'x/ポンプ.md']).path, 'ポンプ.md');
  assert.equal(resolveLink('ポンプ', ['ポンプ.md', 'x/ポンプ.md']).ambiguous, false);
});

test('firstLink と pagePathFor', () => {
  assert.deepEqual(firstLink('見出し [[ページB|別名]] と [[C]]'), { target: 'ページB', heading: null, alias: '別名' });
  assert.equal(firstLink('リンクなし'), null);
  assert.equal(pagePathFor(' 分析/手法.md '), '分析/手法.md');
  assert.equal(pagePathFor('新規ページ'), '新規ページ.md');
});

/* ---------------- リネーム・移動に伴うリンク書き換え ---------------- */
const OLD = ['A.md', 'ポンプ.md', '設備/バルブ.md', '設備/メモ.md', 'x/メモ.md'];
const mv = (map) => { const nf = OLD.map((f) => map[f] ?? f); return { map, nf }; };

test('リネーム: 名前形式のリンクは新しい名前に、別名と見出しは保持される', () => {
  const { map, nf } = mv({ 'ポンプ.md': 'ポンプ装置.md' });
  const r = rewriteLinks('[[ポンプ]] と [[ポンプ#章|別名]] と [[A]]', 'A.md', OLD, map, nf);
  assert.equal(r.text, '[[ポンプ装置]] と [[ポンプ装置#章|別名]] と [[A]]');
  assert.equal(r.count, 2);
});

test('フォルダへの移動: 名前形式で名前が一意なら書き換え不要、パス形式は新しいパスへ', () => {
  const { map, nf } = mv({ '設備/バルブ.md': '保全/バルブ.md' });
  assert.equal(rewriteLinks('[[バルブ]]', 'A.md', OLD, map, nf).count, 0);
  assert.equal(rewriteLinks('[[設備/バルブ]]', 'A.md', OLD, map, nf).text, '[[保全/バルブ]]');
  assert.equal(rewriteLinks('[[設備/バルブ.md]]', 'A.md', OLD, map, nf).text, '[[保全/バルブ.md]]');
});

test('移動した結果ファイル名が重複するときは、リンクをパス形式にして取り違えを防ぐ', () => {
  const { map, nf } = mv({ 'ポンプ.md': '設備/メモ2.md', '設備/メモ.md': 'x2/メモ.md' }); // メモが x/ と x2/ に
  const r = rewriteLinks('[[設備/メモ]]', 'A.md', OLD, map, nf);
  assert.equal(r.text, '[[x2/メモ]]');
  const { map: m2, nf: n2 } = mv({ 'ポンプ.md': 'x/ポンプ.md', '設備/メモ.md': 'ポンプ.md' });
  assert.equal(linkTextFor('x/メモ.md', ['x/メモ.md', 'y/メモ.md'], 'メモ'), 'x/メモ');
  assert.equal(rewriteLinks('[[メモ]]', 'A.md', OLD, m2, n2).count, 0); // 無関係な移動は触らない
});

test('同じ名前が複数あるとき、リンク元と同じフォルダの方に解決されていたものだけが書き換わる', () => {
  const { map, nf } = mv({ '設備/メモ.md': '設備/メモ改.md' });
  assert.equal(rewriteLinks('[[メモ]]', '設備/バルブ.md', OLD, map, nf).text, '[[メモ改]]'); // 設備/ のメモを指していた
  assert.equal(rewriteLinks('[[メモ]]', 'x/他.md', OLD, map, nf).count, 0); // x/メモ を指していた
});
