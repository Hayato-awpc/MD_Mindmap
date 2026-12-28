import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse, serialize } from '../src/markdown.js';
import { Editor } from '../src/editor.js';

const SRC = `---
type: mindmap
---
# 根
## A
### A1
### A2
## B
## C
### C1
`;

const setup = () => {
  const ed = new Editor(parse(SRC));
  const root = ed.doc.roots[0];
  const [A, B, C] = root.children;
  return { ed, root, A, B, C, A1: A.children[0], A2: A.children[1], C1: C.children[0] };
};
const outline = (doc) => {
  const out = [];
  const walk = (ns, d) => ns.forEach((n) => { out.push('  '.repeat(d) + n.text); walk(n.children, d + 1); });
  walk(doc.roots, 0);
  return out.join('\n');
};
const reload = (ed) => parse(serialize(ed.doc));

test('Tab: 子ノード追加、Enter: 兄弟追加(直後に挿入)', () => {
  const { ed, A, A1 } = setup();
  const child = ed.addChild(A, 'A3');
  assert.equal(A.children.at(-1), child);
  const sib = ed.addSibling(A1, 'A1b');
  assert.equal(A.children[1], sib);
  assert.match(serialize(ed.doc), /### A1\n### A1b\n### A2\n### A3\n## B/);
});

test('ルートでEnter/Deleteは何もしない', () => {
  const { ed, root } = setup();
  assert.equal(ed.addSibling(root), null);
  assert.equal(ed.remove(root), null);
  assert.equal(serialize(ed.doc), SRC);
});

test('削除は対象とその子孫だけで、隣のノードを選択先にする', () => {
  const { ed, A, B } = setup();
  const next = ed.remove(A);
  assert.equal(next, B);
  assert.equal(outline(ed.doc), '根\n  B\n  C\n    C1');
});

test('移動: 階層が変わり、保存・再読み込み後も維持される', () => {
  const { ed, A, C } = setup();
  ed.move(C, A); // C(とC1)をAの子の末尾へ
  assert.equal(outline(reload(ed)), '根\n  A\n    A1\n    A2\n    C\n      C1\n  B');
  assert.match(serialize(ed.doc), /### C\n#### C1\n/);
  assert.equal(outline(reload(ed)), outline(ed.doc));
});

test('同じ親の中での並べ替え', () => {
  const { ed, root, A, C } = setup();
  ed.move(C, root, 0);
  assert.deepEqual(root.children.map((n) => n.text), ['C', 'A', 'B']);
  ed.move(C, root, 3); // 末尾へ
  assert.deepEqual(root.children.map((n) => n.text), ['A', 'B', 'C']);
});

test('自分の子孫の下への移動(循環)は拒否される', () => {
  const { ed, A, A1 } = setup();
  assert.equal(ed.move(A, A1), null);
  assert.equal(ed.move(A, A), null);
  assert.equal(serialize(ed.doc), SRC);
});

test('Undo/Redoで操作が往復し、全Undoで元の文字列に戻る', () => {
  const { ed, root, A, B, C, A1 } = setup();
  ed.addChild(B, 'B1');
  ed.addSibling(A1, 'X');
  ed.setText(C, 'C改');
  ed.move(A, B);
  ed.toggleFold(root);
  ed.remove(B);
  const finalText = serialize(ed.doc);
  assert.notEqual(finalText, SRC);
  while (ed.undo());
  assert.equal(serialize(ed.doc), SRC);
  while (ed.redo());
  assert.equal(serialize(ed.doc), finalText);
});

test('新しい操作をするとRedoは破棄される', () => {
  const { ed, A } = setup();
  ed.addChild(A, 'x');
  ed.undo();
  assert.equal(ed.history.canRedo, true);
  ed.addChild(A, 'y');
  assert.equal(ed.history.canRedo, false);
});

test('編集していない行は元のまま保存される', () => {
  const src = '# 根\n##   余白あり  \n## B\n';
  const ed = new Editor(parse(src));
  ed.setText(ed.doc.roots[0].children[1], 'B2');
  assert.equal(serialize(ed.doc), '# 根\n##   余白あり  \n## B2\n');
});

test('折りたたみ中の親に子を追加すると展開される(Undoで戻る)', () => {
  const { ed, A } = setup();
  ed.toggleFold(A);
  assert.equal(A.meta.fold, true);
  assert.match(serialize(ed.doc), /## A <!-- mm:fold -->/);
  ed.addChild(A, 'new');
  assert.equal(A.meta.fold, undefined);
  ed.undo();
  assert.equal(A.meta.fold, true);
});

test('矢印キー移動', () => {
  const { ed, root, A, B, C, A1, A2, C1 } = setup();
  assert.equal(ed.navigate(root, 'right'), A);
  assert.equal(ed.navigate(A, 'left'), root);
  assert.equal(ed.navigate(A, 'down'), B);
  assert.equal(ed.navigate(A, 'up'), A); // 同じ階層の前がなければ動かない
  assert.equal(ed.navigate(A2, 'down'), C1); // 親をまたいで同じ階層の次へ
  assert.equal(ed.navigate(C1, 'down'), C1);
  assert.equal(ed.navigate(A1, 'down'), A2);
  ed.toggleFold(A);
  assert.equal(ed.navigate(A, 'right'), A); // 折りたたみ中は子へ入らない
  assert.equal(ed.navigate(B, 'down'), C);
  assert.equal(ed.navigate(C, 'right'), C1);
});

test('ドロップ判定: 上25%=前、下25%=後ろ、中央=子', () => {
  const { ed } = setup();
  assert.equal(ed.dropZone(0), 'before');
  assert.equal(ed.dropZone(0.24), 'before');
  assert.equal(ed.dropZone(0.5), 'child');
  assert.equal(ed.dropZone(0.76), 'after');
  assert.equal(ed.dropZone(1), 'after');
});

test('planDrop: 子/前/後ろの挿入位置、ルートへは常に子、自分と子孫・ルートの移動は不可', () => {
  const { ed, root, A, B, C, A1 } = setup();
  assert.deepEqual(ed.planDrop(C, B, 'child'), { parent: B, index: 0, zone: 'child' });
  assert.deepEqual(ed.planDrop(C, A, 'before'), { parent: root, index: 0, zone: 'before' });
  assert.deepEqual(ed.planDrop(C, A, 'after'), { parent: root, index: 1, zone: 'after' });
  assert.deepEqual(ed.planDrop(A1, root, 'before'), { parent: root, index: 3, zone: 'child' });
  assert.equal(ed.planDrop(A, A1, 'child'), null);
  assert.equal(ed.planDrop(A, A, 'after'), null);
  assert.equal(ed.planDrop(root, B, 'child'), null);
});

test('ドロップで移動し、保存・再読み込み後も階層が維持される(兄弟として前に挿入)', () => {
  const { ed, A, B, C, A2 } = setup();
  const plan = ed.planDrop(A2, C, 'before');
  ed.move(A2, plan.parent, plan.index);
  assert.equal(outline(reload(ed)), '根\n  A\n    A1\n  B\n  A2\n  C\n    C1');
  ed.undo();
  assert.equal(serialize(ed.doc), SRC);
});

test('位置が変わらない移動は何も起こさず、Undo履歴にも積まれない', () => {
  const { ed, root, A, B } = setup();
  const plan = ed.planDrop(A, B, 'before'); // Aは既にBの前
  ed.move(A, plan.parent, plan.index);
  assert.equal(ed.history.canUndo, false);
  const plan2 = ed.planDrop(A, A, 'after');
  assert.equal(plan2, null);
  assert.equal(serialize(ed.doc), SRC);
});

test('折りたたまれたノードの子としてドロップすると展開される', () => {
  const { ed, A, B } = setup();
  ed.toggleFold(A);
  const plan = ed.planDrop(B, A, 'child');
  ed.move(B, plan.parent, plan.index);
  assert.equal(A.meta.fold, undefined);
  assert.equal(A.children.at(-1), B);
});
