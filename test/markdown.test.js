import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse, serialize, parseLinks, isMindmap, getProp } from '../src/markdown.js';

const SAMPLE = `---
type: mindmap
mindmap-layout: right
mindmap-theme: vibrant
mindmap-line: curve
mindmap-node: rounded
---
# マインドマップ
## [[test]]
### New Title
## New Title
## 操作性
### 矢印キーで移動出来ないのが微妙
### 結局Xmindの操作性が最強
### あとはMD出力とリンク機能やな
## New Title

`;

test('サンプルがそのまま往復できる', () => {
  assert.equal(serialize(parse(SAMPLE)), SAMPLE);
});

test('階層が正しく復元される', () => {
  const doc = parse(SAMPLE);
  assert.equal(doc.roots.length, 1);
  const root = doc.roots[0];
  assert.equal(root.text, 'マインドマップ');
  assert.deepEqual(root.children.map((n) => n.text), ['[[test]]', 'New Title', '操作性', 'New Title']);
  assert.equal(root.children[2].children.length, 3);
  assert.equal(isMindmap(doc), true);
  assert.equal(getProp(doc, 'mindmap-layout'), 'right');
});

test('CRLFと末尾改行なしも保持される', () => {
  const crlf = SAMPLE.replace(/\n/g, '\r\n');
  assert.equal(serialize(parse(crlf)), crlf);
  const noFinal = '# a\n## b';
  assert.equal(serialize(parse(noFinal)), noFinal);
});

test('本文・コードブロック内の#・未知の記法を壊さない', () => {
  const src = '---\ntype: mindmap\nfoo: [1, 2]\n---\n前置き\n# 根\nメモ1\n\n```\n# これは見出しではない\n```\n## 子\n|表|\n|--|\n';
  const doc = parse(src);
  assert.equal(doc.roots[0].children.length, 1);
  assert.equal(doc.roots[0].note.includes('# これは見出しではない'), true);
  assert.equal(serialize(doc), src);
});

test('レベル飛び・独自スペースも未編集なら保持される', () => {
  const src = '# a\n### c\n##  b  \n';
  assert.equal(serialize(parse(src)), src);
  assert.equal(parse(src).roots[0].children.length, 2);
});

test('mmコメントを解析し、編集時に再生成される', () => {
  const doc = parse('# a\n## b <!-- mm:fold -->\n');
  const b = doc.roots[0].children[0];
  assert.equal(b.text, 'b');
  assert.equal(b.meta.fold, true);
  b.text = 'b2';
  b.dirty = true;
  assert.equal(serialize(doc), '# a\n## b2 <!-- mm:fold -->\n');
});

test('Wikiリンクを抽出できる', () => {
  assert.deepEqual(parseLinks('x [[設備保全/ポンプ#章|別名]] y [[test]]'), [
    { target: '設備保全/ポンプ', heading: '章', alias: '別名' },
    { target: 'test', heading: null, alias: null },
  ]);
});
