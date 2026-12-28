import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evalNodeText, formatNumber, normalize } from '../src/calc.js';

const ev = (s) => evalNodeText(s)?.text;

test('四則演算と優先順位・括弧・単項マイナス', () => {
  assert.equal(ev('1+2='), '1+2=3');
  assert.equal(ev('2+3*4='), '2+3*4=14');
  assert.equal(ev('(2+3)*4='), '(2+3)*4=20');
  assert.equal(ev('-3+5='), '-3+5=2');
  assert.equal(ev('2*-3='), '2*-3=-6');
  assert.equal(ev('10-4-3='), '10-4-3=3');   // 左結合
  assert.equal(ev('100/5/2='), '100/5/2=10');
  assert.equal(ev(' 1 + 2 = '), '1 + 2=3');
  assert.equal(ev('((1+2))='), '((1+2))=3');
});

test('小数点と有効数字(最大5桁)', () => {
  assert.equal(ev('1/3='), '1/3=0.33333');
  assert.equal(ev('100/3='), '100/3=33.333');
  assert.equal(ev('2/3='), '2/3=0.66667');
  assert.equal(ev('0.1+0.2='), '0.1+0.2=0.3');   // 浮動小数点の誤差が出ない
  assert.equal(ev('1.5*2='), '1.5*2=3');
  assert.equal(ev('12345678/1='), '12345678/1=12346000'); // 桁数が多い整数も有効数字5桁
  assert.equal(ev('99999.5*1='), '99999.5*1=100000');       // 丸めで桁が繰り上がるケース
  assert.equal(ev('0.000012345678*1='), '0.000012345678*1=0.000012346');
  assert.equal(ev('-1/3='), '-1/3=-0.33333');
  assert.equal(ev('5-5='), '5-5=0');
});

test('式にカンマがあれば、結果の整数部を3桁ごとにカンマ区切りにする', () => {
  assert.equal(ev('1,200*3='), '1,200*3=3,600');
  assert.equal(ev('1,000+2,500.5='), '1,000+2,500.5=3,500.5');
  assert.equal(ev('1,234,567*1,000='), '1,234,567*1,000=1,234,600,000');
  assert.equal(ev('1000*3='), '1000*3=3000');        // カンマが無ければ付けない
  assert.equal(ev('1,000/3='), '1,000/3=333.33');
  assert.equal(ev('-1,500*2='), '-1,500*2=-3,000');
});

test('全角入力・×÷を受け付け、半角に正規化して出力する', () => {
  assert.equal(normalize('１，２００×３＝'), '1,200*3=');
  assert.equal(ev('１，２００×３＝'), '1,200*3=3,600');
  assert.equal(ev('（１＋２）÷３＝'), '(1+2)/3=1');
});

test('極端な値は指数表記', () => {
  assert.equal(formatNumber(1.23456e-9), '1.2346e-9');
  assert.equal(formatNumber(1.23456e25), '1.2346e25');
  assert.equal(formatNumber(-0), '0');
});

test('対象外のテキストは null(通常のノードとして扱う)', () => {
  for (const t of ['1+2', 'メモ', '合計 1+2=', 'a+1=', '=', ' = ', '1+2==', '1+2=3', '1+2=3=', '+-*/()=', '()=', 'x=1+2=', '2^3=']) {
    assert.equal(evalNodeText(t), null, t);
  }
});

test('計算できない式は error を返し、テキストは変えない', () => {
  for (const t of ['1/0=', '(1+2=', '1+2)=', '1+=', '*3=', '1 2=', '1.2.3=', '2(3)=']) {
    const r = evalNodeText(t);
    assert.ok(r && r.error && !r.text, t);
  }
});
