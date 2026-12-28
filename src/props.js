// ノードの本文(見出しの下の行)の先頭にある「キー:: 値」(Obsidian の Dataview 形式のインラインフィールド)の読み書き。
// 行は配列のまま扱い、属性以外の行(本文・画像・コードブロック等)には一切触れない。
// 値が複数行のときは、2文字以上インデントした続きの行で表す。

const PROP_RE = /^([^\s#>|`*+\-[!:][^:]*?):: ?(.*)$/;
const CONT_RE = /^(?: {2}|\t)/;

/** 先頭(空行の後)に連続する属性ブロックを読む。属性が無ければ start=end=0。 */
export function readProps(note) {
  let i = 0;
  while (i < note.length && note[i].trim() === '') i++;
  const start = i, entries = [];
  while (i < note.length) {
    const m = PROP_RE.exec(note[i]);
    if (!m) break;
    const s = i;
    let value = m[2].replace(/\s+$/, '');
    i++;
    while (i < note.length && CONT_RE.test(note[i])) { value += `\n${note[i].replace(CONT_RE, '').replace(/\s+$/, '')}`; i++; }
    entries.push({ key: m[1].trim(), value: value.replace(/^\n/, ''), start: s, end: i });
  }
  return entries.length ? { entries, start, end: i } : { entries, start: 0, end: 0 };
}

const fmt = (key, value) => {
  const [first, ...rest] = String(value).split('\n');
  return [`${key}:: ${first}`.trimEnd(), ...rest.map((l) => `  ${l}`.trimEnd().replace(/^$/, '  '))];
};

export const getProp = (note, key) => readProps(note).entries.find((e) => e.key === key)?.value;
export const allProps = (note) => {
  const out = {};
  for (const e of readProps(note).entries) if (!(e.key in out)) out[e.key] = e.value;
  return out;
};

export function setProp(note, key, value) {
  const { entries, end } = readProps(note);
  const lines = fmt(key, value);
  const e = entries.find((x) => x.key === key);
  return e ? [...note.slice(0, e.start), ...lines, ...note.slice(e.end)] : [...note.slice(0, end), ...lines, ...note.slice(end)];
}

export function removeProp(note, key) {
  const e = readProps(note).entries.find((x) => x.key === key);
  return e ? [...note.slice(0, e.start), ...note.slice(e.end)] : note;
}

/** キー名だけを付け替える(値と位置は保つ)。 */
export function renameProp(note, oldKey, newKey) {
  const e = readProps(note).entries.find((x) => x.key === oldKey);
  if (!e) return note;
  const out = [...note];
  out[e.start] = out[e.start].replace(/^[^:]*?::/, `${newKey}::`);
  return out;
}

/** 本文の最後の(空行でない)行の直後に行を足す。 */
export function appendLines(note, lines) {
  let i = note.length;
  while (i > 0 && note[i - 1].trim() === '') i--;
  return [...note.slice(0, i), ...lines, ...note.slice(i)];
}
