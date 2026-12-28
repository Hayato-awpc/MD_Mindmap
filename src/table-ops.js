// 比較テーブルの編集操作(Editor のコマンドの組み合わせ。複数の変更は1回のUndoにまとめる)。UI非依存。
import { isSummary } from './markdown.js';
import { allProps, getProp, removeProp, renameProp, setProp } from './props.js';
import { newColumnId, normalizeValue, parseCsv, readTable, removeTable, writeTable } from './table.js';

export const rowsOf = (parent) => parent.children.filter((c) => !isSummary(c));
export const getTable = (parent) => readTable(parent.note);
const save = (ed, parent, def) => ed.setNote(parent, writeTable(parent.note, def));
const mustTable = (parent) => { const d = readTable(parent.note); if (!d || d.error) throw new Error('比較テーブルが無い、または読み込めません'); return d; };

export function createTable(ed, parent) {
  if (readTable(parent.note)) return false;
  save(ed, parent, { columns: [], show: [], titleName: '名前', extra: {} });
  return true;
}
export function removeTableDef(ed, parent) { ed.setNote(parent, removeTable(parent.note)); } // 属性値(各行の本文)は残す

export function addColumn(ed, parent, { name = '新しい列', type = 'text', options } = {}) {
  const def = mustTable(parent);
  const id = newColumnId(def, name);
  const col = { id, name: name.trim() || id, type };
  if (options?.length) col.options = options;
  def.columns.push(col);
  save(ed, parent, def);
  return id;
}

/** 列の名前・型・選択肢・幅・表示/非表示の変更。ID(=各行の属性キー)は変えないので、値は失われない。 */
export function updateColumn(ed, parent, id, patch) {
  const def = mustTable(parent);
  const col = def.columns.find((c) => c.id === id);
  if (!col) return false;
  for (const [k, v] of Object.entries(patch)) { if (v === undefined || v === false || v === '') delete col[k]; else col[k] = v; }
  if (!col.name) col.name = col.id;
  save(ed, parent, def);
  return true;
}

export function moveColumn(ed, parent, id, toIndex) {
  const def = mustTable(parent);
  const i = def.columns.findIndex((c) => c.id === id);
  if (i < 0) return false;
  const [c] = def.columns.splice(i, 1);
  def.columns.splice(Math.max(0, Math.min(toIndex, def.columns.length)), 0, c);
  save(ed, parent, def);
  return true;
}

export function setShow(ed, parent, id, on) {
  const def = mustTable(parent);
  def.show = def.show.filter((x) => x !== id);
  if (on) def.show.push(id);
  save(ed, parent, def);
}

export function setTableOption(ed, parent, patch) {
  const def = mustTable(parent);
  Object.assign(def, patch);
  save(ed, parent, def);
}

/** 列の削除: 列定義と、全行のその列の値を、1回のUndoで消す。 */
export function deleteColumn(ed, parent, id) {
  const def = mustTable(parent);
  if (!def.columns.some((c) => c.id === id)) return false;
  ed.batch(() => {
    for (const r of rowsOf(parent)) if (getProp(r.note, id) !== undefined) ed.setNote(r, removeProp(r.note, id));
    def.columns = def.columns.filter((c) => c.id !== id);
    def.show = def.show.filter((x) => x !== id);
    save(ed, parent, def);
  });
  return true;
}

/** その列に値が入っている行の数(削除前の確認表示用)。 */
export const countValues = (parent, id) => rowsOf(parent).filter((r) => (getProp(r.note, id) ?? '') !== '').length;

/** セルの値を設定する(空欄にするとその属性行を消す)。型の検証は呼び出し側で normalizeValue を使う。 */
export function setCell(ed, row, id, value) {
  const cur = getProp(row.note, id) ?? '';
  if (cur === value) return false;
  ed.setNote(row, value === '' ? removeProp(row.note, id) : setProp(row.note, id, value));
  return true;
}
export const cellValues = (row) => allProps(row.note);

export function addRow(ed, parent, afterRow = null, text = '') {
  const node = afterRow ? ed.addSibling(afterRow, text) : ed.addChild(parent, text);
  if (node) ed.adopt([node]); // 画面側のノード所属(どのファイルのノードか)を更新する
  return node;
}
export const duplicateRows = (ed, rows) => ed.batch(() => rows.map((r) => ed.duplicate(r)).filter(Boolean));
export const deleteRows = (ed, rows) => ed.removeMany(rows);

/** 行を beforeRow の前へ(null なら最後へ)移動する。行の並び順=兄弟ノードの順序。 */
export function moveRows(ed, parent, rows, beforeRow = null) {
  const idx = beforeRow ? parent.children.indexOf(beforeRow) : parent.children.indexOf(rowsOf(parent).at(-1)) + 1;
  return ed.moveMany(rows, parent, idx);
}

/** 並べ替えた結果(ordered)を、実際の兄弟ノードの順序に反映する。 */
export function applyOrder(ed, parent, ordered) {
  ed.batch(() => {
    ordered.forEach((row, i) => {
      const cur = rowsOf(parent);
      if (cur[i] !== row) ed.moveMany([row], parent, parent.children.indexOf(cur[i]));
    });
  });
}

/** 行列(先頭行=見出し、先頭列=行名)を取り込む。見出しが既存の列名と一致すればその列へ、無ければ列を追加する。 */
export function importMatrix(ed, parent, matrix) {
  if (matrix.length < 2 || matrix[0].length < 1) return { rows: 0, columns: 0 };
  let newCols = 0;
  ed.batch(() => {
    let def = mustTable(parent);
    const ids = matrix[0].slice(1).map((h) => {
      const name = String(h).trim();
      let col = def.columns.find((c) => c.name === name || c.id === name);
      if (!col) { addColumn(ed, parent, { name: name || '列' }); def = mustTable(parent); col = def.columns.at(-1); newCols++; }
      return col;
    });
    for (const r of matrix.slice(1)) {
      const row = ed.addChild(parent, String(r[0] ?? '').replace(/\s*\n\s*/g, ' ').trim());
      ed.adopt([row]);
      ids.forEach((col, j) => {
        const n = normalizeValue(col, r[j + 1] ?? '');
        setCell(ed, row, col.id, n.ok ? n.value : String(r[j + 1]).trim()); // 型に合わない値も、失わずにそのまま取り込む
      });
    }
  });
  return { rows: matrix.length - 1, columns: newCols };
}
export const importCsvText = (ed, parent, text) => importMatrix(ed, parent, parseCsv(text));
export { renameProp };
