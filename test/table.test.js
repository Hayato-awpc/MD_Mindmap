import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse, serialize, nodeLineMap } from '../src/markdown.js';
import { buildBase, countNodes } from '../src/base.js';
import { Editor } from '../src/editor.js';
import { readProps, setProp, removeProp, renameProp, getProp, appendLines, allProps } from '../src/props.js';
import { readTable, writeTable, newColumnId, normalizeValue, compareValues, matchCond, toCsv, parseCsv, displayValue, parseDate } from '../src/table.js';
import * as T from '../src/table-ops.js';
import { findPathLink, findImages } from '../src/links.js';

/* ---------------- 属性(キー:: 値) ---------------- */
test('属性: 読み書き・複数行・属性以外の行は変えない', () => {
  const note = ['価格:: 100', '流量:: 90', '  L/min', '', '本文の段落', '#### 構造のような行'];
  const { entries, end } = readProps(note);
  assert.deepEqual(entries.map((e) => [e.key, e.value]), [['価格', '100'], ['流量', '90\nL/min']]);
  assert.equal(end, 3);
  assert.deepEqual(setProp(note, '価格', '200').slice(0, 2), ['価格:: 200', '流量:: 90']);
  assert.deepEqual(setProp(note, '材質', 'SUS304').slice(0, 5), ['価格:: 100', '流量:: 90', '  L/min', '材質:: SUS304', '']);
  assert.deepEqual(removeProp(note, '流量'), ['価格:: 100', '', '本文の段落', '#### 構造のような行']);
  assert.deepEqual(setProp([], 'a', '1\n2'), ['a:: 1', '  2']);
  assert.deepEqual(setProp([], 'a', ''), ['a::']);
  assert.equal(getProp(['a::', '  b'], 'a'), 'b');
  assert.deepEqual(renameProp(['価格:: 1'], '価格', '値段'), ['値段:: 1']);
  assert.deepEqual(appendLines(['x', '', ''], ['![[a.png]]']), ['x', '![[a.png]]', '', '']);
});

test('属性: 先頭でない行・普通の文章・表・コードは属性として読まない', () => {
  assert.equal(readProps(['本文', '価格:: 1']).entries.length, 0);
  assert.equal(readProps(['- a:: 1']).entries.length, 0);
  assert.equal(readProps(['| a:: 1 |']).entries.length, 0);
  assert.equal(readProps(['', '', '価格:: 1']).entries.length, 1); // 先頭の空行は許容
  assert.deepEqual(allProps(['a:: 1', 'a:: 2']), { a: '1' });
});

/* ---------------- 列定義 ---------------- */
test('列定義: 書き込み→読み込みで同じ内容。未知のキーも保持。他の本文は変えない', () => {
  const def = { columns: [{ id: '価格', name: '価格(税込)', type: 'number', width: 120 }, { id: '材質', name: '材質', type: 'select', options: ['SUS304', 'SUS316'], hidden: true }], show: ['価格'], titleName: '製品名', maxAttrs: 2, extra: { future: { a: 1 } } };
  const note = writeTable(['価格:: 1', '説明文'], def);
  assert.equal(note[0], '価格:: 1');                 // 属性の後ろに入る
  assert.equal(note[1], '```mmtable');
  assert.equal(note.at(-2), '');                     // 次の本文との間に空行
  assert.equal(note.at(-1), '説明文');
  const back = readTable(note);
  assert.deepEqual({ ...back }, { ...def });
  assert.deepEqual(writeTable(note, back), note);   // 往復で変化しない
});

test('列定義: 壊れたJSONは error を返し、ブロックは書き換えない', () => {
  const note = ['```mmtable', '{ broken', '```'];
  assert.match(readTable(note).error, /解釈できません/);
  assert.equal(readTable(['普通の本文']), null);
});

test('列ID: 列名から作り、重複や特殊文字を避ける', () => {
  const def = { columns: [{ id: '価格' }, { id: '価格-2' }] };
  assert.equal(newColumnId(def, '価格'), '価格-3');
  assert.equal(newColumnId(def, '  流量 (L/min)  '), '流量 (L/min)');
  assert.equal(newColumnId(def, '- メモ::'), 'メモ_');
  assert.equal(newColumnId({ columns: [] }, '###'), 'col');
});

/* ---------------- 値の検証 ---------------- */
test('値: 型ごとの検証と正規化', () => {
  const n = (type, v, extra = {}) => normalizeValue({ type, ...extra }, v);
  assert.deepEqual(n('number', ' １，２００.5 '), { ok: true, value: '1200.5' });
  assert.equal(n('number', '10万円').ok, false);
  assert.equal(n('number', '').value, '');
  assert.deepEqual(n('boolean', 'はい'), { ok: true, value: 'true' });
  assert.equal(n('boolean', 'たぶん').ok, false);
  assert.equal(n('select', 'SUS304', { options: ['SUS304'] }).ok, true);
  assert.equal(n('select', 'SUS999', { options: ['SUS304'] }).ok, false);
  assert.equal(n('select', 'なんでも', { options: [] }).ok, true);
  assert.equal(n('url', 'https://example.com/a?b=1').ok, true);
  assert.equal(n('url', 'example.com').ok, false);
  assert.equal(n('date', '2026/3/5').value, '2026-03-05');
  assert.equal(n('date', '2026年12月31日').value, '2026-12-31');
  assert.equal(n('date', '2026-02-30').ok, false);
  assert.equal(parseDate('２０２６／１／２'), '2026-01-02');
  assert.equal(n('text', ' 前後の空白 \n 2行目 ').value, '前後の空白 \n 2行目');
  assert.equal(displayValue({ type: 'boolean' }, 'true'), '✓');
  assert.equal(displayValue({ type: 'text' }, ''), null);
});

test('並べ替え・絞り込み: 数値は数として比較、空欄は最後', () => {
  const num = { type: 'number' };
  assert.deepEqual(['100', '9', '', '25', 'x'].sort((a, b) => compareValues(num, a, b)), ['9', '25', '100', 'x', '']);
  assert.ok(compareValues({ type: 'date' }, '2026-01-02', '2026-01-10') < 0);
  assert.ok(compareValues({ type: 'text' }, 'ポンプ2', 'ポンプ10') < 0);   // 自然順
  assert.equal(matchCond(num, '15', { op: 'gt', value: '9' }), true);       // 文字列比較なら false になるケース
  assert.equal(matchCond(num, '', { op: 'gt', value: '9' }), false);
  assert.equal(matchCond({ type: 'text' }, 'SUS304', { op: 'contains', value: 'sus' }), true);
  assert.equal(matchCond({ type: 'text' }, '', { op: 'empty' }), true);
  assert.equal(matchCond({ type: 'text' }, 'a', { op: 'neq', value: 'A' }), false);
});

test('CSV: 引用符・カンマ・改行を含むセルの往復、BOM・CRLF・タブ区切り', () => {
  const m = [['名前', '備考'], ['A,1', 'He said "hi"\n2行目'], ['B', '']];
  assert.deepEqual(parseCsv(toCsv(m)), m);
  assert.deepEqual(parseCsv('\uFEFFa,b\r\n1,2\r\n'), [['a', 'b'], ['1', '2']]);
  assert.deepEqual(parseCsv('a\tb\n1\t2'), [['a', 'b'], ['1', '2']]);
});

/* ---------------- 編集操作(ノードと表の同期・Undo) ---------------- */
const SRC = '---\ntype: mindmap\n---\n# 設備選定\n## ポンプ\n### ポンプA\n### ポンプB\n#### 構造\n### ポンプC\n## 別枝\n';
const setup = () => {
  const ed = new Editor(parse(SRC));
  const P = ed.doc.roots[0].children[0];
  const [A, B, C] = P.children;
  return { ed, P, A, B, C };
};

test('テーブル作成: 既存ノードはそのまま、親の本文に列定義だけが入る。往復しても変わらない', () => {
  const { ed, P } = setup();
  assert.equal(T.createTable(ed, P), true);
  assert.equal(T.createTable(ed, P), false);
  const out = serialize(ed.doc);
  assert.match(out, /## ポンプ\n```mmtable\n\{\n {2}"columns": \[\],\n {2}"show": \[\]\n\}\n```\n### ポンプA\n/);
  assert.equal(serialize(parse(out)), out);
  assert.equal(T.rowsOf(P).length, 3);
});

test('列とセル: 追加・入力・列名変更でも値は失われず、Markdownに保存・復元される', () => {
  const { ed, P, A, B } = setup();
  T.createTable(ed, P);
  const price = T.addColumn(ed, P, { name: '価格', type: 'number' });
  const mat = T.addColumn(ed, P, { name: '材質', type: 'select', options: ['SUS304', 'SUS316'] });
  T.setCell(ed, A, price, '100000');
  T.setCell(ed, A, mat, 'SUS304');
  T.setCell(ed, B, price, '150000');
  T.updateColumn(ed, P, price, { name: '価格(税込)' });           // 表示名だけ変える
  const out = serialize(ed.doc);
  assert.match(out, /### ポンプA\n価格:: 100000\n材質:: SUS304\n### ポンプB\n価格:: 150000\n#### 構造/);
  const re = parse(out);
  const P2 = re.roots[0].children[0];
  assert.equal(readTable(P2.note).columns[0].name, '価格(税込)');
  assert.equal(getProp(P2.children[1].note, '価格'), '150000');   // ID(=キー)は変わっていない
  assert.equal(serialize(re), out);
  T.setCell(ed, A, mat, '');                                       // 空欄にすると属性行が消える
  assert.doesNotMatch(serialize(ed.doc), /材質:: SUS304/);
});

test('列の削除: 定義と全行の値が1回のUndoでまとめて戻る', () => {
  const { ed, P, A, B } = setup();
  T.createTable(ed, P);
  const c1 = T.addColumn(ed, P, { name: '価格' });
  const c2 = T.addColumn(ed, P, { name: '流量' });
  T.setCell(ed, A, c1, '1'); T.setCell(ed, B, c1, '2'); T.setCell(ed, A, c2, '9');
  const before = serialize(ed.doc);
  assert.equal(T.countValues(P, c1), 2);
  T.deleteColumn(ed, P, c1);
  const after = serialize(ed.doc);
  assert.doesNotMatch(after, /価格/);
  assert.match(after, /流量:: 9/);
  ed.undo();
  assert.equal(serialize(ed.doc), before);   // 1回のUndoで定義も全行の値も戻る
  ed.redo();
  assert.equal(serialize(ed.doc), after);
});

test('列の並べ替え・幅・表示設定', () => {
  const { ed, P } = setup();
  T.createTable(ed, P);
  const a = T.addColumn(ed, P, { name: 'a' }), b = T.addColumn(ed, P, { name: 'b' }), c = T.addColumn(ed, P, { name: 'c' });
  T.moveColumn(ed, P, c, 0);
  T.updateColumn(ed, P, b, { width: 150, hidden: true });
  T.setShow(ed, P, a, true);
  const d = readTable(P.note);
  assert.deepEqual(d.columns.map((x) => x.id), [c, a, b]);
  assert.deepEqual([d.columns[2].width, d.columns[2].hidden, d.show], [150, true, [a]]);
  T.updateColumn(ed, P, b, { hidden: false });
  assert.equal(readTable(P.note).columns[2].hidden, undefined);
});

test('行: 追加・複製(子ノードも)・削除・並べ替えが兄弟ノードの順序と同期する', () => {
  const { ed, P, A, B, C } = setup();
  T.createTable(ed, P);
  const col = T.addColumn(ed, P, { name: '価格' });
  T.setCell(ed, B, col, '5');
  const n = T.addRow(ed, P, A, '新行');                              // A の直後
  assert.deepEqual(T.rowsOf(P).map((r) => r.text), ['ポンプA', '新行', 'ポンプB', 'ポンプC']);
  const [copy] = T.duplicateRows(ed, [B]);
  assert.deepEqual(T.rowsOf(P).map((r) => r.text), ['ポンプA', '新行', 'ポンプB', 'ポンプB', 'ポンプC']);
  assert.equal(getProp(copy.note, col), '5');                         // 値も複製される
  assert.equal(copy.children[0].text, '構造');                        // 子ノードも複製される
  assert.notEqual(copy.children[0], B.children[0]);
  T.moveRows(ed, P, [C], A);                                          // C を A の前へ
  assert.deepEqual(T.rowsOf(P).map((r) => r.text)[0], 'ポンプC');
  T.deleteRows(ed, [n, copy]);
  assert.deepEqual(T.rowsOf(P).map((r) => r.text), ['ポンプC', 'ポンプA', 'ポンプB']);
  while (ed.undo()); // 全部戻る(createTable まで)
  assert.equal(serialize(ed.doc), SRC);
});

test('行を移動しても属性は別のノードに付け替わらない(属性は行ノードの本文に入っている)', () => {
  const { ed, P, A, B, C } = setup();
  T.createTable(ed, P);
  const col = T.addColumn(ed, P, { name: '価格' });
  T.setCell(ed, A, col, '1'); T.setCell(ed, B, col, '2'); T.setCell(ed, C, col, '3');
  T.moveRows(ed, P, [C], A);
  ed.moveMany([B], ed.doc.roots[0], 1);                                // 別の親へ
  const re = parse(serialize(ed.doc));
  const find = (t) => { let r; const w = (ns) => ns.forEach((n) => { if (n.text === t) r = n; w(n.children); }); w(re.roots); return r; };
  assert.deepEqual(['ポンプA', 'ポンプB', 'ポンプC'].map((t) => getProp(find(t).note, col)), ['1', '2', '3']);
});

test('並べ替えの確定(applyOrder)・CSVの取り込み', () => {
  const { ed, P, A, B, C } = setup();
  T.createTable(ed, P);
  T.applyOrder(ed, P, [C, B, A]);
  assert.deepEqual(T.rowsOf(P).map((r) => r.text), ['ポンプC', 'ポンプB', 'ポンプA']);
  ed.undo();                                                           // 1回のUndoで元の順
  assert.deepEqual(T.rowsOf(P).map((r) => r.text), ['ポンプA', 'ポンプB', 'ポンプC']);
  const r = T.importCsvText(ed, P, '製品名,価格,材質\r\nポンプD,"1,200",SUS304\r\nポンプE,,');
  assert.deepEqual(r, { rows: 2, columns: 2 });
  const d = readTable(P.note);
  assert.deepEqual(d.columns.map((c) => c.name), ['価格', '材質']);
  const D = T.rowsOf(P).at(-2);
  assert.equal(D.text, 'ポンプD');
  assert.equal(getProp(D.note, '価格'), '1,200');                       // 型が text の列は入力のまま
  const n = ed.history.size;
  ed.undo();
  assert.equal(ed.history.size, n - 1);                                 // 取り込み全体が1回のUndo
  assert.equal(T.rowsOf(P).length, 3);
});

test('テーブルのないMarkdownは従来どおり。mmtableブロック内の # は見出しにならない', () => {
  const src = '# 根\n## 親\n```mmtable\n{\n  "columns": [],\n  "show": []\n}\n```\n### 子\n';
  const doc = parse(src);
  assert.equal(doc.roots[0].children[0].children.length, 1);
  assert.equal(serialize(doc), src);
  assert.equal(readTable(parse('# 根\n## 親\n### 子\n').roots[0].children[0].note), null);
});

/* ---------------- パスのリンク・画像 ---------------- */
test('パスのリンク: [パス] と [表示名](パス)。Wikiリンク・普通の[括弧]は対象外', () => {
  const f = findPathLink;
  assert.deepEqual(f('仕様 [C:\\Docs\\仕様書.pdf]'), { kind: 'path', path: 'C:\\Docs\\仕様書.pdf', label: 'C:\\Docs\\仕様書.pdf' });
  assert.equal(f('[../資料/図面.dwg] を参照').path, '../資料/図面.dwg');
  assert.equal(f('[./a/b]').path, './a/b');
  assert.equal(f('[\\\\server\\share\\x.xlsx]').path, '\\\\server\\share\\x.xlsx');
  assert.equal(f('[/mnt/data/file.txt]').path, '/mnt/data/file.txt');
  assert.equal(f('[docs/spec.pdf]').path, 'docs/spec.pdf');
  assert.deepEqual(f('[仕様書](docs/spec%20v2.pdf)'), { kind: 'path', path: 'docs/spec v2.pdf', label: '仕様書' });
  assert.equal(f('[サイト](https://example.com)').kind, 'url');
  for (const t of ['[重要]', '[[ページ]]', '[A/B]', '![図](a.png)', '![[a.png]]', 'メモ [1]', '[x]']) assert.equal(f(t), null, t);
});

test('画像の埋め込み: ![[画像]] と ![代替](パス)。外部URL・画像以外は対象外', () => {
  assert.deepEqual(findImages(['価格:: 1', '![[attachments/pump.png]]', '本文 ![[x.JPG|200]]', '![図](a%20b.webp)', '![[メモ]]', '![x](https://e.com/a.png)']), ['attachments/pump.png', 'x.JPG', 'a b.webp']);
  assert.deepEqual(findImages([]), []);
});

/* ---------------- Phase 7: 行番号→ノード / Baseマップ ---------------- */
test('検索結果の行番号から、その行を含むノードを求められる(Frontmatter・本文・属性の行を含む)', () => {
  const src = '---\ntype: mindmap\n---\n前置き\n# 根\n## A\n本文1\n本文2\n### A1\n価格:: 10\n## B\n';
  const doc = parse(src);
  const map = nodeLineMap(doc);
  const lines = src.split('\n');
  const nodeAt = (needle) => { const L = lines.findIndex((l) => l.includes(needle)); let hit = null; for (const e of map) if (e.line <= L) hit = e.node; return hit?.text; };
  assert.equal(nodeAt('# 根'), '根');
  assert.equal(nodeAt('本文2'), 'A');
  assert.equal(nodeAt('価格:: 10'), 'A1');
  assert.equal(nodeAt('## B'), 'B');
  assert.deepEqual(map.map((e) => lines[e.line]), ['# 根', '## A', '### A1', '## B']);   // 見出し行の位置が合っている
});

test('Baseマップ: フォルダ階層・空フォルダ・ファイルを、フォルダ→ファイルの順に名前順で並べる', () => {
  const files = ['A.md', '設備/ポンプ.md', '設備/バルブ.md', '設備/保全/月次.md', 'メモ/x.md'].map((path) => ({ path, mtime: 1 }));
  const t = buildBase('', files, ['設備', '設備/保全', 'メモ', '空', 'メモ/空2']);
  const ja = (a, b) => a.localeCompare(b, 'ja', { numeric: true });
  assert.deepEqual(t.children.map((c) => `${c.kind}:${c.name}`), [...['メモ', '空', '設備'].sort(ja).map((n) => `folder:${n}`), 'file:A']);
  const eq = t.children.find((c) => c.name === '設備');
  assert.deepEqual(eq.children.map((c) => `${c.kind}:${c.name}`), ['folder:保全', 'file:バルブ', 'file:ポンプ']);
  assert.equal(t.fileCount, 5);
  assert.equal(t.dirCount, 5);
  assert.equal(eq.fileCount, 3);
  assert.equal(countNodes(t), 1 + 5 + 5);
});

test('Baseマップ: 起点フォルダ配下だけを対象にし、起点が空・存在しなくても壊れない', () => {
  const files = ['A.md', '設備/ポンプ.md', '設備/保全/月次.md', '設備2/x.md'].map((path) => ({ path }));
  const t = buildBase('設備', files, ['設備', '設備/保全', '設備2']);
  assert.equal(t.name, '設備');
  assert.deepEqual(t.children.map((c) => c.path), ['設備/保全', '設備/ポンプ.md']);   // 「設備2」は混ざらない
  const none = buildBase('無い', files, ['設備']);
  assert.deepEqual([none.children.length, none.fileCount], [0, 0]);
});
