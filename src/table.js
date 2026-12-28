// 比較テーブル: 列定義(親ノード本文の ```mmtable``` ブロック)と、セル値の検証・並べ替え・絞り込み・CSV(UI非依存)。
// データの正本はノードそのもの: 行=親の直下の子ノード(行名=見出し)、セル=行ノードの本文の「列ID:: 値」。
import { readProps } from './props.js';
import { normalize } from './calc.js';

export const COL_TYPES = ['text', 'number', 'boolean', 'select', 'url', 'date'];
export const TYPE_LABEL = { text: 'テキスト', number: '数値', boolean: '真偽値', select: '選択肢', url: 'URL', date: '日付' };
const OPEN = /^```mmtable\s*$/, CLOSE = /^```\s*$/;

/* ---------------- 列定義(ブロック)の読み書き ---------------- */
export function findTableBlock(note) {
  const s = note.findIndex((l) => OPEN.test(l));
  if (s < 0) return null;
  const e = note.findIndex((l, i) => i > s && CLOSE.test(l));
  return e < 0 ? null : { start: s, end: e + 1 }; // end は含まない
}

/** @returns {null | {columns:Array, show:string[], titleName:string, titleWidth?:number, maxAttrs?:number, extra:object, error?:string}} */
export function readTable(note) {
  const b = findTableBlock(note);
  if (!b) return null;
  let obj;
  try { obj = JSON.parse(note.slice(b.start + 1, b.end - 1).join('\n')); } catch { return { columns: [], show: [], titleName: '名前', extra: {}, error: 'mmtable の内容(JSON)を解釈できません' }; }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { columns: [], show: [], titleName: '名前', extra: {}, error: 'mmtable の内容を解釈できません' };
  const seen = new Set();
  const columns = (Array.isArray(obj.columns) ? obj.columns : [])
    .filter((c) => c && typeof c.id === 'string' && c.id && !seen.has(c.id) && seen.add(c.id))
    .map((c) => {
      const col = { id: c.id, name: typeof c.name === 'string' && c.name ? c.name : c.id, type: COL_TYPES.includes(c.type) ? c.type : 'text' };
      if (Array.isArray(c.options)) col.options = c.options.map(String);
      if (Number.isFinite(c.width)) col.width = c.width;
      if (c.hidden) col.hidden = true;
      return col;
    });
  const { columns: _c, show, titleName, titleWidth, maxAttrs, ...extra } = obj;
  return {
    columns,
    show: (Array.isArray(show) ? show : []).filter((id) => seen.has(id)),
    titleName: typeof titleName === 'string' && titleName ? titleName : '名前',
    ...(Number.isFinite(titleWidth) ? { titleWidth } : {}),
    ...(Number.isInteger(maxAttrs) && maxAttrs >= 0 ? { maxAttrs } : {}),
    extra,
  };
}

export function stringifyTable(def) {
  const o = [['columns', def.columns.map((c) => {
    const x = { id: c.id, name: c.name, type: c.type };
    if (c.options) x.options = c.options;
    if (c.width) x.width = c.width;
    if (c.hidden) x.hidden = true;
    return x;
  })], ['show', def.show]];
  if (def.titleName && def.titleName !== '名前') o.push(['titleName', def.titleName]);
  if (def.titleWidth) o.push(['titleWidth', def.titleWidth]);
  if (def.maxAttrs !== undefined) o.push(['maxAttrs', def.maxAttrs]);
  for (const [k, v] of Object.entries(def.extra ?? {})) o.push([k, v]);
  const lines = ['{'];
  o.forEach(([k, v], i) => {
    const comma = i < o.length - 1 ? ',' : '';
    if (k === 'columns' && v.length) {
      lines.push('  "columns": [');
      v.forEach((c, j) => lines.push(`    ${JSON.stringify(c)}${j < v.length - 1 ? ',' : ''}`));
      lines.push(`  ]${comma}`);
    } else lines.push(`  ${JSON.stringify(k)}: ${JSON.stringify(v)}${comma}`);
  });
  lines.push('}');
  return lines;
}

/** 列定義を本文へ書き込む(既存ブロックは置換、無ければ属性ブロックの直後に挿入)。他の行は変えない。 */
export function writeTable(note, def) {
  const block = ['```mmtable', ...stringifyTable(def), '```'];
  const b = findTableBlock(note);
  if (b) return [...note.slice(0, b.start), ...block, ...note.slice(b.end)];
  const at = readProps(note).end;
  const next = note[at];
  return [...note.slice(0, at), ...block, ...(next !== undefined && next.trim() !== '' ? [''] : []), ...note.slice(at)];
}

export function removeTable(note) {
  const b = findTableBlock(note);
  return b ? [...note.slice(0, b.start), ...note.slice(b.end)] : note;
}

/** 列IDは「作成時の列名」を元にする(Markdownで読みやすい)。以後は変えない。重複は -2, -3… を付ける。 */
export function newColumnId(def, name) {
  let base = String(name ?? '').trim().replace(/::?/g, '_').replace(/[\r\n]+/g, ' ').replace(/^[\s#>|`*+\-[!:]+/, '') || 'col';
  const used = new Set(def.columns.map((c) => c.id));
  let id = base, n = 2;
  while (used.has(id)) id = `${base}-${n++}`;
  return id;
}

/* ---------------- 値の検証・表示 ---------------- */
export function parseNumber(text) {
  const t = normalize(String(text)).replace(/[,\s]/g, '');
  if (!/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(t)) return null;
  return t.replace(/^\+/, '');
}
const BOOL_T = ['true', 'yes', 'on', '1', 'はい', '○', '〇', '✓', '✔', 'y'], BOOL_F = ['false', 'no', 'off', '0', 'いいえ', '×', '✗', 'n'];
export const parseBool = (t) => { const s = String(t).trim().toLowerCase(); return BOOL_T.includes(s) ? 'true' : BOOL_F.includes(s) ? 'false' : null; };
export function parseDate(text) {
  const m = /^(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?$/.exec(normalize(String(text)).trim());
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return `${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}
export const isUrl = (t) => /^(?:[a-z][a-z0-9+.-]*:\/\/\S+|mailto:\S+)$/i.test(String(t).trim());

/** ユーザー入力 → 保存する値。空欄は許容(value='')。型に合わない入力は ok:false とエラー文を返す。 */
export function normalizeValue(col, text) {
  const t = String(text ?? '').replace(/\r\n?/g, '\n').trim();
  if (t === '') return { ok: true, value: '' };
  const bad = (error) => ({ ok: false, error });
  switch (col.type) {
    case 'number': { const n = parseNumber(t); return n === null ? bad('数値を入力してください') : { ok: true, value: n }; }
    case 'boolean': { const b = parseBool(t); return b === null ? bad('true / false(はい・いいえ、○・×)で入力してください') : { ok: true, value: b }; }
    case 'select': return col.options?.length && !col.options.includes(t) ? bad(`候補にありません(${col.options.join(' / ')})`) : { ok: true, value: t };
    case 'url': return isUrl(t) ? { ok: true, value: t } : bad('URL(https://… など)を入力してください');
    case 'date': { const d = parseDate(t); return d === null ? bad('日付(例: 2026-12-31 / 2026/12/31)を入力してください') : { ok: true, value: d }; }
    default: return { ok: true, value: t };
  }
}

/** 地図のノード上に出す短い表示。空は null。 */
export function displayValue(col, raw) {
  if (raw === undefined || raw === '') return null;
  if (col.type === 'boolean') return raw === 'true' ? '✓' : raw === 'false' ? '✗' : raw;
  return raw.replace(/\s*\n\s*/g, ' ');
}

/* ---------------- 並べ替え・絞り込み(表示用) ---------------- */
export function compareValues(col, a, b) {
  const ea = a === undefined || a === '', eb = b === undefined || b === '';
  if (ea || eb) return ea === eb ? 0 : ea ? 1 : -1; // 空欄は常に最後
  if (col.type === 'number') {
    const x = parseNumber(a), y = parseNumber(b);
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
    return Number(x) - Number(y);
  }
  if (col.type === 'boolean') return (a === 'true') - (b === 'true');
  if (col.type === 'date') return a < b ? -1 : a > b ? 1 : 0;
  return String(a).localeCompare(String(b), 'ja', { numeric: true });
}

export const FILTER_OPS = { contains: '含む', eq: '等しい', neq: '等しくない', gt: '＞', ge: '≧', lt: '＜', le: '≦', empty: '空', notempty: '空でない' };
export function matchCond(col, raw, cond) {
  const v = raw ?? '';
  if (cond.op === 'empty') return v === '';
  if (cond.op === 'notempty') return v !== '';
  const q = String(cond.value ?? '');
  if (['gt', 'ge', 'lt', 'le'].includes(cond.op)) {
    const cmp = col?.type === 'number' ? (parseNumber(v) !== null && parseNumber(q) !== null ? Number(parseNumber(v)) - Number(parseNumber(q)) : NaN) : (v === '' ? NaN : compareValues(col ?? { type: 'text' }, v, q));
    if (Number.isNaN(cmp)) return false;
    return cond.op === 'gt' ? cmp > 0 : cond.op === 'ge' ? cmp >= 0 : cond.op === 'lt' ? cmp < 0 : cmp <= 0;
  }
  const a = v.toLowerCase(), b = q.toLowerCase();
  return cond.op === 'eq' ? a === b : cond.op === 'neq' ? a !== b : a.includes(b);
}

/* ---------------- CSV ---------------- */
export function toCsv(matrix) {
  const q = (s) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  return matrix.map((r) => r.map((c) => q(String(c ?? ''))).join(',')).join('\r\n') + '\r\n';
}

/** CSV/TSV を行列にする(引用符・セル内改行・CRLF対応。区切りは、先頭行にタブがあればタブ、なければカンマ)。 */
export function parseCsv(text, forcedDelim) {
  const src = text.replace(/^\uFEFF/, '');
  const delim = forcedDelim ?? (/\t/.test(src.split(/\r?\n/, 1)[0]) ? '\t' : ',');
  const rows = [];
  let row = [], cell = '', inQ = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (inQ) {
      if (c === '"') { if (src[i + 1] === '"') { cell += '"'; i++; } else inQ = false; } else cell += c;
    } else if (c === '"' && cell === '') inQ = true;
    else if (c === delim) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && src[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c !== ''));
}
