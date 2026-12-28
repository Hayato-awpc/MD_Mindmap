import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveLink, firstLink, pagePathFor } from '../src/links.js';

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
