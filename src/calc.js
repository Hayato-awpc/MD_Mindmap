// ノードのテキストが「数式=」で終わるときの四則演算(UI非依存)。
// 対象: 末尾が "=" で、"=" より前が 数字・小数点(.)・カンマ(,)・+ - * / ( ) だけのテキスト。累乗(^)は対象外。
// 全角の数字・記号(１＋２＝ など)と × ÷ − も受け付ける(IME入力のまま使えるように)。

/** 結果の有効数字の最大桁数 */
export const SIG_DIGITS = 5;

const ALLOWED = /^[0-9.,+\-*/()\s]+$/;

/** 全角→半角、× ÷ − を + - * / 用の記号へ */
export function normalize(text) {
  return text
    .replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/\u3000/g, ' ')
    .replace(/×/g, '*')
    .replace(/÷/g, '/')
    .replace(/[−－]/g, '-');
}

function parseExpr(src) {
  const tokens = [];
  const re = /\s*(?:(\d[\d,]*(?:\.\d+)?|\.\d+)|([+\-*/()]))/y;
  let pos = 0;
  while (pos < src.length) {
    re.lastIndex = pos;
    const m = re.exec(src);
    if (!m) { if (src.slice(pos).trim() === '') break; throw new Error('式を解釈できません'); }
    tokens.push(m[1] !== undefined ? { n: Number(m[1].replace(/,/g, '')) } : { op: m[2] });
    pos = re.lastIndex;
  }
  let i = 0;
  const peek = () => tokens[i];
  const expr = () => {
    let v = term();
    while (peek()?.op === '+' || peek()?.op === '-') v = tokens[i++].op === '+' ? v + term() : v - term();
    return v;
  };
  const term = () => {
    let v = unary();
    while (peek()?.op === '*' || peek()?.op === '/') {
      const op = tokens[i++].op, r = unary();
      if (op === '/' && r === 0) throw new Error('0で割れません');
      v = op === '*' ? v * r : v / r;
    }
    return v;
  };
  const unary = () => {
    if (peek()?.op === '-') { i++; return -unary(); }
    if (peek()?.op === '+') { i++; return unary(); }
    return primary();
  };
  const primary = () => {
    const t = tokens[i++];
    if (!t) throw new Error('式が途中で終わっています');
    if (t.n !== undefined) return t.n;
    if (t.op === '(') {
      const v = expr();
      if (tokens[i++]?.op !== ')') throw new Error('括弧が閉じていません');
      return v;
    }
    throw new Error('式を解釈できません');
  };
  const v = expr();
  if (i < tokens.length) throw new Error('式を解釈できません');
  if (!Number.isFinite(v)) throw new Error('計算結果が大きすぎます');
  return v;
}

/** 有効数字 sig 桁に丸めて文字列にする。useComma なら整数部を3桁ごとにカンマ区切り。 */
export function formatNumber(v, useComma = false, sig = SIG_DIGITS) {
  if (v === 0 || Object.is(v, -0)) return '0';
  const neg = v < 0, a = Math.abs(v);
  const rounded = Number(a.toPrecision(sig));
  const exp = Number(rounded.toExponential(sig - 1).split('e')[1]);
  let s;
  if (exp >= 21 || exp < -6) { // 極端に大きい/小さい値は指数表記
    s = rounded.toExponential(sig - 1).replace(/\.?0+e/, 'e').replace('e+', 'e');
  } else {
    s = rounded.toFixed(Math.min(100, Math.max(0, sig - 1 - exp)));
    if (s.includes('.')) s = s.replace(/\.?0+$/, '');
    if (useComma) s = s.replace(/^\d+/, (m) => m.replace(/\B(?=(\d{3})+(?!\d))/g, ','));
  }
  return (neg ? '-' : '') + s;
}

/**
 * @returns {null | {text:string, value:number} | {error:string}}
 *   null: 計算の対象ではない(通常のテキスト) / text: "式=結果" に置き換えたテキスト / error: 計算できない(テキストは変えない)
 */
export function evalNodeText(text) {
  const t = normalize(text).trim();
  if (!t.endsWith('=')) return null;
  const body = t.slice(0, -1).trim();
  if (!body || !ALLOWED.test(body) || !/\d/.test(body)) return null;
  try {
    const value = parseExpr(body);
    return { text: `${body}=${formatNumber(value, body.includes(','))}`, value };
  } catch (e) {
    return { error: `計算できません: ${e.message}` };
  }
}
