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

/* ---------------- Phase 2: 要約ノード・複数ノード操作 ---------------- */
import { isSummary } from '../src/markdown.js';

const SRC2 = `# 根
## T1
## T2
## T3
## T4 <!-- mm:fold -->
### T4a
## X
`;
const setup2 = () => {
  const ed = new Editor(parse(SRC2));
  const root = ed.doc.roots[0];
  const [T1, T2, T3, T4, X] = root.children;
  return { ed, root, T1, T2, T3, T4, X };
};

test('要約: 作成すると最後の対象の直後に入り、範囲がMarkdownに保存・復元される', () => {
  const { ed, root, T1, T2, T3 } = setup2();
  const s = ed.createSummary([T1, T2]);
  assert.equal(isSummary(s), true);
  assert.equal(root.children.indexOf(s), 2); // T1,T2,要約,T3...
  ed.setText(s, '前半');
  const text = serialize(ed.doc);
  assert.match(text, /## T2\n## 前半 <!-- mm:summary=1\.\.2 -->\n## T3/);
  const re = parse(text);
  const rs = re.roots[0].children[2];
  assert.equal(isSummary(rs), true);
  assert.deepEqual(rs.targets.map((t) => t.text), ['T1', 'T2']);
  assert.equal(serialize(re), text); // 再読み込みしても同一
});

test('要約: 読み込んだ未編集ファイルはそのまま往復し、前に挿入すると範囲が自動で更新される', () => {
  const src = '# r\n## a\n## b\n## c\n## 要約 <!-- mm:summary=2..3 -->\n';
  assert.equal(serialize(parse(src)), src);
  const ed = new Editor(parse(src));
  const r = ed.doc.roots[0];
  ed.addSibling(r.children[0], 'new'); // aの後ろに挿入 → b,c は3..4番目になる
  assert.match(serialize(ed.doc), /## 要約 <!-- mm:summary=3\.\.4 -->/);
  ed.undo();
  assert.equal(serialize(ed.doc), src);
});

test('要約: 親が異なるノードやルートでは作れない。作成のUndoで元に戻る', () => {
  const { ed, root, T1, T4 } = setup2();
  assert.equal(ed.createSummary([root]), null);
  const sub = T4.children[0];
  assert.equal(ed.createSummary([T1, sub]), null);
  ed.createSummary([T1]);
  ed.undo();
  assert.equal(serialize(ed.doc), SRC2);
});

test('要約: 対象をすべて削除すると要約も消え、一部なら残って範囲が縮む。Undoで全復元', () => {
  const { ed, root, T1, T2, T3 } = setup2();
  const s = ed.createSummary([T1, T2]);
  ed.setText(s, 'S');
  const base = serialize(ed.doc);
  ed.removeMany([T1]);
  assert.match(serialize(ed.doc), /## S <!-- mm:summary=1 -->/);
  ed.removeMany([T2]);
  assert.equal(root.children.includes(s), false);
  assert.equal(root.children.length, 3); // T3, T4, X
  while (ed.undo());
  assert.equal(serialize(ed.doc), SRC2);
  while (ed.redo());
  assert.equal(root.children.includes(s), false);
  ed.undo(); ed.undo();
  assert.equal(serialize(ed.doc), base);
});

test('要約ノードを選んだ削除は要約だけが消える', () => {
  const { ed, root, T1, T2 } = setup2();
  const s = ed.createSummary([T1, T2]);
  ed.removeMany([s]);
  assert.equal(serialize(ed.doc), SRC2);
});

test('removeMany: 親子を同時に選んでも二重に消さず、ルートは除外、選択先は残った隣', () => {
  const { ed, root, T1, T2, T3, T4, X } = setup2();
  const next = ed.removeMany([root, T2, T4, T4.children[0], T3]);
  assert.equal(next, X);
  assert.deepEqual(root.children.map((n) => n.text), ['T1', 'X']);
  assert.equal(ed.removeMany([root]), null);
  ed.undo();
  assert.equal(serialize(ed.doc), SRC2);
});

test('moveMany: 複数ノードを文書順のまま別の親へ。保存・再読み込みで維持、Undoで完全復元', () => {
  const { ed, root, T1, T3, X } = setup2();
  const plan = ed.planDropMany([X, T1], root.children[1], 'child'); // 選択順が逆でも文書順 T1,X
  ed.moveMany([X, T1], plan.parent, plan.index);
  assert.equal(outline(reload(ed)), '根\n  T2\n    T1\n    X\n  T3\n  T4\n    T4a');
  ed.undo();
  assert.equal(serialize(ed.doc), SRC2);
});

test('moveMany: 同じ親内の並べ替えでindexが正しく補正される', () => {
  const { ed, root, T1, T2, T3, T4, X } = setup2();
  ed.moveMany([T1, T2], root, 4); // X の手前(index 4 = Xの位置)へ
  assert.deepEqual(root.children.map((n) => n.text), ['T3', 'T4', 'T1', 'T2', 'X']);
  ed.undo();
  assert.deepEqual(root.children.map((n) => n.text), ['T1', 'T2', 'T3', 'T4', 'X']);
});

test('moveMany: 位置不変は履歴に積まず、循環・要約への移動は拒否', () => {
  const { ed, root, T1, T2, T3, T4 } = setup2();
  ed.moveMany([T2, T3], root, 1);
  assert.equal(ed.history.canUndo, false);
  assert.equal(ed.moveMany([T4], T4.children[0]), null);
  const s = ed.createSummary([T1]);
  assert.equal(ed.moveMany([T2], s), null);
  assert.equal(ed.planDropMany([T2], s, 'child'), null);
  assert.equal(ed.planDropMany([s], T3, 'child'), null);
});

test('要約の対象が全て別の親へ移動したら要約も消える(Undo可)', () => {
  const { ed, root, T1, T2, T3 } = setup2();
  ed.createSummary([T1, T2]);
  ed.moveMany([T1, T2], T3, 0);
  assert.equal(root.children.some(isSummary), false);
  ed.undo();
  assert.equal(root.children.some(isSummary), true);
  assert.equal(root.children[0], T1);
});

test('矢印キー: 上下は要約を飛ばし、要約から左は対象へ', () => {
  const { ed, root, T1, T2, T3 } = setup2();
  const s = ed.createSummary([T1, T2]);
  assert.equal(ed.navigate(T2, 'down'), T3);
  assert.equal(ed.navigate(T3, 'up'), T2);
  assert.equal(ed.navigate(s, 'left'), T1);
  assert.equal(ed.navigate(root, 'right'), T1);
});

/* ---------------- Phase 3: 展開フラグ・共有履歴 ---------------- */
import { History, ownersOf } from '../src/history.js';

test('展開フラグ: 保存・再読み込み・Undoができ、未編集の行は変わらない', () => {
  const src = '# 根\n## [[B]]\n## 他\n';
  const ed = new Editor(parse(src));
  const link = ed.doc.roots[0].children[0];
  ed.toggleExpand(link);
  assert.equal(serialize(ed.doc), '# 根\n## [[B]] <!-- mm:expand -->\n## 他\n');
  assert.equal(parse(serialize(ed.doc)).roots[0].children[0].meta.expand, true);
  ed.undo();
  assert.equal(serialize(ed.doc), src);
});

test('複数ファイルのエディタで履歴を共有し、操作した側を特定できる', () => {
  const h = new History();
  const a = new Editor(parse('# A\n## a1\n'), h);
  const b = new Editor(parse('# B\n## b1\n'), h);
  a.addChild(a.doc.roots[0], 'a2');
  b.addChild(b.doc.roots[0], 'b2');
  const c1 = h.undo(); // 最後に操作した b が戻る
  assert.deepEqual(ownersOf(c1), [b]);
  assert.equal(b.doc.roots[0].children.length, 1);
  assert.equal(a.doc.roots[0].children.length, 2);
  const c2 = h.undo();
  assert.deepEqual(ownersOf(c2), [a]);
  h.redo(); h.redo();
  assert.equal(b.doc.roots[0].children.length, 2);
  // 複数ファイルにまたがる操作を1回のUndoにまとめた場合、両方が対象になる
  a.setText(a.doc.roots[0].children[0], 'x');
  b.setText(b.doc.roots[0].children[0], 'y');
  h.merge(2);
  assert.deepEqual(new Set(ownersOf(h.undo())), new Set([a, b]));
  assert.equal(a.doc.roots[0].children[0].text, 'a1');
});

/* ---------------- Phase 4: フローティングトピック ---------------- */
test('フローティングトピック: H1として末尾に追加され、位置が保存・復元される', () => {
  const ed = new Editor(parse('# 根\n## a\n'));
  const f = ed.addFloating('浮き', { x: 120.4, y: 80.6 });
  assert.equal(serialize(ed.doc), '# 根\n## a\n# 浮き <!-- mm:pos=120,81 -->\n');
  const re = parse(serialize(ed.doc));
  assert.equal(re.roots.length, 2);
  assert.equal(re.roots[1].meta.pos, '120,81');
  assert.equal(serialize(re), serialize(ed.doc));
  ed.setPos(f, { x: 5, y: 6 });
  assert.match(serialize(ed.doc), /# 浮き <!-- mm:pos=5,6 -->/);
  ed.undo(); ed.undo();
  assert.equal(serialize(ed.doc), '# 根\n## a\n');
});

test('フローティングトピック: 削除できる(子ごと・Undo可)。主ルートは削除できない', () => {
  const ed = new Editor(parse('# 根\n## a\n# 浮き <!-- mm:pos=1,2 -->\n## 浮き子\n'));
  const [root, fl] = ed.doc.roots;
  assert.equal(ed.removeMany([root]), null);
  assert.equal(ed.removeMany([fl, fl.children[0]]) !== null, true);
  assert.equal(serialize(ed.doc), '# 根\n## a\n');
  ed.undo();
  assert.equal(serialize(ed.doc), '# 根\n## a\n# 浮き <!-- mm:pos=1,2 -->\n## 浮き子\n');
});

test('フローティングトピックは階層移動・要約の対象にならない', () => {
  const ed = new Editor(parse('# 根\n## a\n# 浮き\n'));
  const [root, fl] = ed.doc.roots;
  assert.equal(ed.moveMany([fl], root.children[0]), null);
  assert.equal(ed.createSummary([fl]), null);
  assert.equal(ed.addSibling(fl), null);
});

/* ---------------- Phase 4: ファイルをまたぐ移動 ---------------- */
const pair = () => {
  const h = new History();
  const a = new Editor(parse('---\ntype: mindmap\n---\n# A\n## a1\n### a1x\n## a2\n## a3\n'), h);
  const b = new Editor(parse('---\ntype: mindmap\n---\n# B\n## b1\n## b2 <!-- mm:fold -->\n### b2x\n'), h);
  const owner = new Map();
  [a, b].forEach((ed) => {
    const reg = (ns) => ns.forEach((n) => { owner.set(n, ed); reg(n.children); });
    reg(ed.doc.roots);
    ed.onAdopt = (nodes, to) => nodes.forEach((n) => owner.set(n, to));
  });
  return { h, a, b, owner, A: a.doc.roots[0], B: b.doc.roots[0] };
};

test('ファイル間移動: 子孫ごと移り、階層(#の数)が移動先に合わせて書き直され、所属が更新される', () => {
  const { a, b, owner, A, B } = pair();
  const [a1, a2] = A.children;
  const b1 = B.children[0];
  a.moveManyTo([a1], b, b1, 0);
  assert.equal(serialize(a.doc).split('---\n')[2], '# A\n## a2\n## a3\n');
  assert.equal(serialize(b.doc).split('---\n')[2], '# B\n## b1\n### a1\n#### a1x\n## b2 <!-- mm:fold -->\n### b2x\n');
  assert.equal(owner.get(a1), b);
  assert.equal(owner.get(a1.children[0]), b); // 子孫も
  assert.equal(owner.get(a2), a);
});

test('ファイル間移動: 1回のUndoで両ファイルが元に戻り、所属も戻る。Redoで再実行', () => {
  const { h, a, b, owner, A, B } = pair();
  const before = [serialize(a.doc), serialize(b.doc)];
  const a1 = A.children[0];
  a.moveManyTo([a1, A.children[2]], b, B, 1); // a1, a3 を b1 の後ろへ
  const after = [serialize(a.doc), serialize(b.doc)];
  assert.notDeepEqual(after, before);
  assert.deepEqual(B.children.map((n) => n.text), ['b1', 'a1', 'a3', 'b2']);
  const cmd = h.undo();
  assert.deepEqual(new Set(ownersOf(cmd)), new Set([a, b]));
  assert.deepEqual([serialize(a.doc), serialize(b.doc)], before);
  assert.equal(owner.get(a1), a);
  h.redo();
  assert.deepEqual([serialize(a.doc), serialize(b.doc)], after);
  assert.equal(owner.get(a1), b);
});

test('ファイル間移動: 折りたたまれた移動先は展開され、対象を失った要約は元ファイルから消える(Undo可)', () => {
  const { h, a, b, A, B } = pair();
  const [a1, a2] = A.children;
  const s = a.createSummary([a2]);
  a.setText(s, '要約');
  const base = [serialize(a.doc), serialize(b.doc)];
  const b2 = B.children[1];
  a.moveManyTo([a2], b, b2, 0);
  assert.equal(b2.meta.fold, undefined);
  assert.equal(A.children.some(isSummary), false);
  h.undo();
  assert.deepEqual([serialize(a.doc), serialize(b.doc)], base);
});

test('ファイル間移動: 要約ノードへの移動・存在しない移動先・ルートの移動は拒否', () => {
  const { a, b, A, B } = pair();
  const bs = b.createSummary([B.children[0]]);
  assert.equal(a.moveManyTo([A.children[0]], b, bs), null);
  assert.equal(a.moveManyTo([A.children[0]], b, A), null); // 移動先ファイルに存在しないノード
  assert.equal(a.moveManyTo([A], b, B), null);
  assert.equal(a.history.canUndo, true); // createSummary 分のみ
  assert.equal(a.planTarget(A.children[0], 'before').index, 0);
  assert.equal(b.planTarget(bs, 'child'), null);
});

/* ---------------- Phase 5: 同じ範囲の要約は1つだけ ---------------- */
test('要約: 同じ範囲には重ねて作れず、既存の要約を取得できる。範囲が違えば作れる', () => {
  const { ed, root, T1, T2, T3 } = setup2();
  const s = ed.createSummary([T1, T2]);
  ed.setText(s, '既存');
  assert.equal(ed.existingSummary([T1, T2]), s);
  assert.equal(ed.existingSummary([T2, T1]), s);   // 選択順は無関係
  assert.equal(ed.createSummary([T1, T2]), null);
  assert.equal(root.children.filter(isSummary).length, 1);
  assert.equal(ed.existingSummary([T1]), null);     // 範囲が違う
  assert.notEqual(ed.createSummary([T1]), null);    // 範囲が違えば作れる
  assert.equal(root.children.filter(isSummary).length, 2);
  assert.equal(ed.existingSummary([T3]), null);
});
