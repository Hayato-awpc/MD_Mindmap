import { parse, serialize, isMindmap } from '/src/markdown.js';
import { Editor } from '/src/editor.js';

const $ = (s) => document.querySelector(s);
const svg = $('#svg'), gView = $('#view'), input = $('#edit'), statusEl = $('#status');
const fileSel = $('#files'), banner = $('#banner'), help = $('#help');

const FONT = '14px "Yu Gothic UI", Meiryo, system-ui, sans-serif';
const ctx = document.createElement('canvas').getContext('2d');
ctx.font = FONT;
const GX = 56, GY = 10, PADX = 12, PADY = 8, LH = 20, MAXW = 320, MINW = 56;
const PALETTE = ['#e5484d', '#f76b15', '#d9a400', '#30a46c', '#0091ff', '#8e4ec6', '#d6409f'];
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const enc = encodeURIComponent;

const S = {
  path: null, ed: null, mtime: 0, sel: null, editing: null,
  view: { x: 60, y: 60, k: 1 },
  unsaved: false, saving: false, error: null, conflict: false, note: '',
};
let boxes = new Map();
let ids = [];

/* ---------- レイアウト(右展開ツリー) ---------- */
function wrap(text) {
  const lines = [];
  let cur = '';
  for (const ch of text) {
    if (cur && ctx.measureText(cur + ch).width > MAXW - PADX * 2) { lines.push(cur); cur = ch; } else cur += ch;
  }
  lines.push(cur);
  return lines;
}
function place(n, x, top) {
  const lines = wrap(n.text);
  const w = Math.max(MINW, ...lines.map((l) => ctx.measureText(l).width + PADX * 2));
  const b = { x, w, h: lines.length * LH + PADY * 2, lines, y: 0 };
  boxes.set(n, b);
  if (!n.children.length || n.meta.fold) { b.y = top + b.h / 2; return b.h; }
  let cy = top, first = 0, last = 0;
  n.children.forEach((c, i) => {
    const h = place(c, x + w + GX, cy);
    const cb = boxes.get(c);
    if (i === 0) first = cb.y;
    last = cb.y;
    cy += h + GY;
  });
  b.y = (first + last) / 2;
  return Math.max(cy - GY - top, b.h);
}

/* ---------- 描画 ---------- */
function render() {
  boxes = new Map();
  ids = [];
  let top = 0;
  for (const r of S.ed.doc.roots) top += place(r, 0, top) + 30;
  let edges = '', nodes = '';
  const draw = (n, depth, color, pb) => {
    const b = boxes.get(n);
    const i = ids.push(n) - 1;
    if (pb) {
      const x1 = pb.x + pb.w, x2 = b.x, mx = (x1 + x2) / 2;
      edges += `<path d="M${x1} ${pb.y}C${mx} ${pb.y} ${mx} ${b.y} ${x2} ${b.y}" stroke="${color}"/>`;
    }
    const cls = ['nd', depth === 0 && 'root', n === S.sel && 'sel', S.drag?.nodes.has(n) && 'dim', /\[\[.+?\]\]/.test(n.text) && 'link'].filter(Boolean).join(' ');
    const text = b.lines.map((l, li) => `<text x="${PADX}" y="${PADY + LH * li + 15}">${esc(l)}</text>`).join('');
    let fold = '';
    if (n.children.length && (n.meta.fold || n === S.sel)) {
      fold = `<g class="fold" data-fold="1" transform="translate(${b.w + 10} ${b.h / 2})"><circle r="8"/><text text-anchor="middle" y="4">${n.meta.fold ? n.children.length : '−'}</text></g>`;
    }
    nodes += `<g class="${cls}" data-i="${i}" style="--c:${color}" transform="translate(${b.x} ${b.y - b.h / 2})"><rect width="${b.w}" height="${b.h}" rx="8"/>${text}${fold}</g>`;
    if (!n.meta.fold) n.children.forEach((c, ci) => draw(c, depth + 1, depth === 0 ? PALETTE[ci % PALETTE.length] : color, b));
  };
  S.ed.doc.roots.forEach((r) => draw(r, 0, '#555', null));
  gView.innerHTML = `<g class="edges">${edges}</g>${nodes}`;
  applyView();
}
function applyView() {
  const { x, y, k } = S.view;
  gView.setAttribute('transform', `translate(${x} ${y}) scale(${k})`);
  if (S.editing) positionInput();
}
function ensureVisible(n) {
  const b = boxes.get(n);
  if (!b) return;
  const r = svg.getBoundingClientRect(), { x, y, k } = S.view, m = 40;
  const left = x + b.x * k, right = x + (b.x + b.w) * k, top = y + (b.y - b.h / 2) * k, bottom = y + (b.y + b.h / 2) * k;
  if (left < m) S.view.x += m - left; else if (right > r.width - m) S.view.x -= right - (r.width - m);
  if (top < m) S.view.y += m - top; else if (bottom > r.height - m) S.view.y -= bottom - (r.height - m);
  applyView();
}

/* ---------- 保存 ---------- */
let saveTimer = null;
function setStatus() {
  let s = '保存済み', st = 'ok';
  if (S.conflict) { s = '外部で変更されています'; st = 'conflict'; }
  else if (S.error) { s = `保存失敗(${S.error}) クリックで再試行`; st = 'err'; }
  else if (S.saving) { s = '保存中…'; st = 'saving'; }
  else if (S.unsaved) { s = '未保存'; st = 'dirty'; }
  statusEl.textContent = s + (S.note ? `  ${S.note}` : '');
  statusEl.dataset.s = st;
}
function touch() {
  S.unsaved = true;
  setStatus();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => save(), 600);
}
async function save(force = false) {
  clearTimeout(saveTimer);
  if (!S.path || !S.unsaved || S.conflict && !force) return;
  if (S.saving) return;
  if (S.editing) { saveTimer = setTimeout(() => save(), 600); return; }
  S.saving = true;
  S.error = null;
  setStatus();
  const content = serialize(S.ed.doc);
  try {
    const r = await fetch(`/api/file?path=${enc(S.path)}`, {
      method: 'PUT', body: content,
      headers: { 'x-base-mtime': String(S.mtime), ...(force ? { 'x-force': '1' } : {}) },
    });
    if (r.status === 409) { S.conflict = true; showConflict(); }
    else if (!r.ok) throw new Error(`HTTP ${r.status}`);
    else {
      S.mtime = (await r.json()).mtime;
      S.conflict = false;
      banner.style.display = 'none';
      S.unsaved = serialize(S.ed.doc) !== content; // 保存中に編集が入っていれば未保存のまま
    }
  } catch (e) {
    S.error = e.message || String(e); // 失敗しても画面上の内容は保持。3秒後に再試行
    saveTimer = setTimeout(() => save(), 3000);
  }
  S.saving = false;
  setStatus();
  if (S.unsaved && !S.error && !S.conflict) saveTimer = setTimeout(() => save(), 300);
}
function showConflict() {
  banner.style.display = 'block';
  banner.innerHTML = 'このファイルは外部で変更されました。<button id="bReload">外部の内容を読み込む(自分の未保存の変更は破棄)</button><button id="bForce">自分の内容で上書き保存</button>';
  $('#bReload').onclick = () => load(S.path, true);
  $('#bForce').onclick = () => save(true);
}
statusEl.addEventListener('click', () => { if (S.error) save(); });
window.addEventListener('beforeunload', (e) => { if (S.unsaved) e.preventDefault(); });

/* ---------- 読み込み・外部変更の検出 ---------- */
const pathOf = (n) => {
  const p = [];
  for (let c = n; c;) { const f = S.ed.find(c); if (!f) break; p.unshift(f.index); c = f.parent; }
  return p;
};
const nodeAt = (ed, p) => {
  let list = ed.doc.roots, n = null;
  for (const i of p) { n = list[i]; if (!n) break; list = n.children; }
  return n || ed.doc.roots[0] || null;
};
async function load(path, keepSel = false) {
  const keep = keepSel && S.ed && S.sel ? pathOf(S.sel) : null;
  const r = await fetch(`/api/file?path=${enc(path)}`);
  if (!r.ok) { S.note = '読み込み失敗'; setStatus(); return; }
  const j = await r.json();
  const doc = parse(j.content);
  S.path = path; S.mtime = j.mtime; S.ed = new Editor(doc);
  S.sel = keep ? nodeAt(S.ed, keep) : doc.roots[0] || null;
  S.unsaved = false; S.error = null; S.conflict = false; S.editing = null;
  input.style.display = 'none';
  banner.style.display = 'none';
  S.note = isMindmap(doc) ? '' : '※ type: mindmap が無いファイルです';
  if (!keep) S.view = { x: 60, y: 60, k: 1 };
  localStorage.setItem('mm.last', path);
  fileSel.value = path;
  setStatus();
  render();
}
setInterval(async () => {
  if (!S.path || S.saving) return;
  try {
    const r = await fetch(`/api/stat?path=${enc(S.path)}`);
    if (!r.ok) return;
    const { mtime } = await r.json();
    if (mtime === S.mtime || S.conflict || drag) return; // ドラッグ中は次回の確認まで反映を保留
    if (!S.unsaved && !S.editing) { await load(S.path, true); S.note = '外部の変更を反映しました'; setStatus(); }
    else { S.conflict = true; showConflict(); setStatus(); }
  } catch { /* サーバ停止中など。次回再試行 */ }
}, 2000);

async function refreshFiles(select) {
  const files = await (await fetch('/api/files')).json();
  fileSel.innerHTML = files.map((f) => `<option value="${esc(f)}">${esc(f)}</option>`).join('');
  if (select) fileSel.value = select;
  return files;
}
fileSel.addEventListener('change', async () => {
  await save();
  if (S.unsaved) { fileSel.value = S.path; return; }
  await load(fileSel.value);
  fileSel.blur();
});
$('#new').addEventListener('click', async () => {
  let name = prompt('新しいファイル名(例: 設備保全 / 分析/手法)');
  if (!name) return;
  name = name.trim();
  if (!name.toLowerCase().endsWith('.md')) name += '.md';
  const title = name.replace(/\.md$/i, '').split('/').pop();
  const r = await fetch(`/api/file?path=${enc(name)}`, { method: 'PUT', body: `---\ntype: mindmap\n---\n# ${title}\n` });
  if (r.status === 409) { alert('同名のファイルが既にあります'); return; }
  if (!r.ok) { alert('作成に失敗しました'); return; }
  await save();
  await refreshFiles(name);
  await load(name);
});
$('#helpBtn').addEventListener('click', () => help.showModal());

/* ---------- 操作 ---------- */
function act(fn) { const r = fn(); touch(); render(); return r; }
function select(n) { S.sel = n; render(); if (n) ensureVisible(n); }

function startEdit(n, isNew = false) {
  S.sel = n;
  S.editing = { node: n, isNew, old: n.text };
  render();
  ensureVisible(n);
  input.value = n.text;
  input.style.display = 'block';
  positionInput();
  input.focus();
  if (!isNew) input.select();
}
function positionInput() {
  const n = S.editing.node, b = boxes.get(n), { x, y, k } = S.view;
  const r = svg.getBoundingClientRect(), pr = svg.parentElement.getBoundingClientRect();
  const w = Math.max(b.w, 140) * k, h = Math.max(b.h, 32) * k;
  Object.assign(input.style, {
    left: `${r.left - pr.left + x + b.x * k}px`, top: `${r.top - pr.top + y + (b.y - b.h / 2) * k - (h - b.h * k) / 2}px`,
    width: `${w}px`, height: `${h}px`, fontSize: `${14 * k}px`,
  });
}
function endEdit(commit) {
  const e = S.editing;
  if (!e) return null;
  S.editing = null;
  input.style.display = 'none';
  input.blur(); // フォーカスを残すと、次のキー操作が画面側に届かない
  const text = input.value.replace(/[\r\n]+/g, ' ');
  const ed = S.ed;
  if (e.isNew && (!commit || text.trim() === '')) {
    const parent = ed.find(e.node)?.parent ?? null;
    ed.undo(); // 空の新規ノードは作らない
    S.sel = parent ?? ed.doc.roots[0] ?? null;
    touch(); render();
    return null;
  }
  if (commit && text !== e.old && text.trim() !== '') {
    ed.setText(e.node, text);
    if (e.isNew) ed.history.merge(2); // 「追加+入力」を1回のUndoにまとめる
    touch();
  }
  render();
  return e.node;
}
input.addEventListener('keydown', (e) => {
  if (e.isComposing || e.keyCode === 229) return; // IME変換中は何もしない
  e.stopPropagation();
  if (e.key === 'Enter') { e.preventDefault(); const n = endEdit(true); if (n) { S.sel = n; render(); } }
  else if (e.key === 'Escape') { e.preventDefault(); endEdit(false); }
  else if (e.key === 'Tab') {
    e.preventDefault();
    const n = endEdit(true);
    if (n) { const c = S.ed.addChild(n); touch(); startEdit(c, true); }
  }
});
input.addEventListener('blur', () => { if (S.editing) endEdit(true); });

document.addEventListener('keydown', (e) => {
  if (e.isComposing || e.keyCode === 229) return;
  const tag = e.target.tagName;
  if (S.editing || tag === 'SELECT' || help.open || !S.ed) return;
  if (drag) { if (e.key === 'Escape') { e.preventDefault(); cancelDrag(); } return; }
  const ed = S.ed, n = S.sel, mod = e.ctrlKey || e.metaKey;
  const stop = () => e.preventDefault();
  if (mod) {
    const k = e.key.toLowerCase();
    if (k === 'z') { stop(); if (e.shiftKey ? ed.redo() : ed.undo()) { touch(); if (!ed.find(S.sel)) S.sel = ed.doc.roots[0]; render(); } }
    else if (k === 'y') { stop(); if (ed.redo()) { touch(); if (!ed.find(S.sel)) S.sel = ed.doc.roots[0]; render(); } }
    else if (k === 's') { stop(); save(true); }
    else if (k === '0') { stop(); S.view = { x: 60, y: 60, k: 1 }; applyView(); }
    return;
  }
  if (e.key === 'F1') { stop(); help.showModal(); return; }
  if (e.key === 'Escape') { S.sel = null; render(); return; }
  if (!n) { if (e.key.startsWith('Arrow') || e.key === 'Tab') { stop(); select(ed.doc.roots[0]); } return; }
  switch (e.key) {
    case 'Tab': { stop(); const c = ed.addChild(n); touch(); startEdit(c, true); break; }
    case 'Enter': { stop(); const s = ed.addSibling(n); if (s) { touch(); startEdit(s, true); } break; }
    case 'F2': case ' ': stop(); startEdit(n); break;
    case 'ArrowUp': stop(); select(ed.navigate(n, 'up')); break;
    case 'ArrowDown': stop(); select(ed.navigate(n, 'down')); break;
    case 'ArrowLeft': stop(); select(ed.navigate(n, 'left')); break;
    case 'ArrowRight': stop(); select(ed.navigate(n, 'right')); break;
    case 'Delete': case 'Backspace': { stop(); const next = ed.remove(n); if (next) { S.sel = next; touch(); render(); ensureVisible(next); } break; }
    case '/': stop(); act(() => ed.toggleFold(n)); break;
    default:
  }
});

/* ---------- マウス ---------- */
let pan = null;      // 空白ドラッグによるパン
let press = null;    // ノード上で押下中(5px動いたらドラッグ開始)
let drag = null;     // ドラッグ中のノード移動
let ov = null;       // ドラッグ中の表示用オーバーレイ
let lastClick = { n: null, t: 0 };
const NS = 'http://www.w3.org/2000/svg';
const subtreeSet = (n, o = new Set()) => { o.add(n); n.children.forEach((c) => subtreeSet(c, o)); return o; };
const toView = (e) => {
  const r = svg.getBoundingClientRect();
  return { x: (e.clientX - r.left - S.view.x) / S.view.k, y: (e.clientY - r.top - S.view.y) / S.view.k };
};
const ZONE_LABEL = { child: '子ノードにする', before: '前に挿入', after: '後ろに挿入' };

function startDrag() {
  drag = { n: press.n, off: press.off, plan: null, target: null };
  S.drag = { nodes: subtreeSet(press.n) }; // 移動元(子孫ごと)を薄く表示
  render();
  ov = document.createElementNS(NS, 'g');
  ov.setAttribute('pointer-events', 'none');
  gView.appendChild(ov);
  svg.classList.add('dragging');
}
function updateDrag(e) {
  const p = toView(e), b0 = boxes.get(drag.n);
  let target = null;
  for (const n of ids) {
    const b = boxes.get(n);
    if (p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y - b.h / 2 && p.y <= b.y + b.h / 2) { target = n; break; }
  }
  let plan = null;
  if (target) {
    const b = boxes.get(target);
    plan = S.ed.planDrop(drag.n, target, S.ed.dropZone((p.y - (b.y - b.h / 2)) / b.h));
  }
  drag.target = target; drag.plan = plan;
  let h = '';
  if (target && plan) {
    const b = boxes.get(target);
    if (plan.zone === 'child') h += `<rect x="${b.x - 4}" y="${b.y - b.h / 2 - 4}" width="${b.w + 8}" height="${b.h + 8}" rx="11" fill="none" stroke="#0b6bcb" stroke-width="3" stroke-dasharray="6 4"/>`;
    else { const ly = plan.zone === 'before' ? b.y - b.h / 2 - GY / 2 : b.y + b.h / 2 + GY / 2; h += `<line x1="${b.x}" x2="${b.x + b.w}" y1="${ly}" y2="${ly}" stroke="#0b6bcb" stroke-width="4" stroke-linecap="round"/>`; }
  }
  const lines = b0.lines.map((l, li) => `<text x="${PADX}" y="${PADY + LH * li + 15}">${esc(l)}</text>`).join('');
  h += `<g class="nd ghost" style="--c:#0b6bcb" opacity=".85" transform="translate(${p.x - drag.off.x} ${p.y - drag.off.y})"><rect width="${b0.w}" height="${b0.h}" rx="8"/>${lines}</g>`;
  const label = target ? (plan ? ZONE_LABEL[plan.zone] : '移動できません') : '';
  if (label) h += `<text class="dlabel" x="${p.x + 14}" y="${p.y + 28}">${esc(label)}</text>`;
  ov.innerHTML = h;
  svg.style.cursor = target && !plan ? 'not-allowed' : '';
}
function endDragState() {
  drag = null; press = null; ov = null; S.drag = null;
  svg.classList.remove('dragging');
  svg.style.cursor = '';
}
function cancelDrag() { endDragState(); render(); }
function finishDrag() {
  const { n, plan } = drag;
  endDragState();
  if (plan) { // 空白や不可の場所へのドロップは何も変更しない
    S.ed.move(n, plan.parent, plan.index);
    S.sel = n;
    touch();
  }
  render();
  if (plan) ensureVisible(n);
}

svg.addEventListener('mousedown', (e) => e.preventDefault()); // 既定のフォーカス移動を止める(編集欄がすぐ閉じる問題の原因)
svg.addEventListener('pointerdown', (e) => {
  if (S.editing) endEdit(true);
  const g = e.target.closest('.nd');
  if (g) {
    const n = ids[Number(g.dataset.i)];
    if (e.target.closest('[data-fold]')) { S.sel = n; act(() => S.ed.toggleFold(n)); return; }
    const now = Date.now(); // 描画で要素が作り直されるため、dblclickイベントに頼らず自前で判定
    if (lastClick.n === n && now - lastClick.t < 500) { lastClick = { n: null, t: 0 }; startEdit(n); return; }
    lastClick = { n, t: now };
    S.sel = n; render(); // マウス選択では自動スクロールしない(押した位置の下で画面が動くのを防ぐ)
    if (S.ed.find(n)?.parent) { // ルートはドラッグ移動できない
      const p = toView(e), b = boxes.get(n);
      press = { n, x: e.clientX, y: e.clientY, off: { x: p.x - b.x, y: p.y - (b.y - b.h / 2) } };
      svg.setPointerCapture(e.pointerId);
    }
    return;
  }
  pan = { x: e.clientX, y: e.clientY, vx: S.view.x, vy: S.view.y, moved: false };
  svg.setPointerCapture(e.pointerId);
  svg.classList.add('panning');
});
svg.addEventListener('pointermove', (e) => {
  if (press && !drag && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 5) startDrag();
  if (drag) { updateDrag(e); return; }
  if (!pan) return;
  if (Math.abs(e.clientX - pan.x) + Math.abs(e.clientY - pan.y) > 3) pan.moved = true;
  S.view.x = pan.vx + e.clientX - pan.x;
  S.view.y = pan.vy + e.clientY - pan.y;
  applyView();
});
svg.addEventListener('pointerup', () => {
  if (drag) { finishDrag(); return; }
  press = null;
  if (pan && !pan.moved && S.sel) { S.sel = null; render(); } // 空白クリックで選択解除
  pan = null;
  svg.classList.remove('panning');
});
svg.addEventListener('pointercancel', () => { if (drag) cancelDrag(); press = null; pan = null; svg.classList.remove('panning'); });
svg.addEventListener('wheel', (e) => {
  e.preventDefault();
  const v = S.view;
  if (e.ctrlKey) {
    const r = svg.getBoundingClientRect(), mx = e.clientX - r.left, my = e.clientY - r.top;
    const k = Math.min(3, Math.max(0.2, v.k * Math.exp(-e.deltaY * 0.0015)));
    v.x = mx - (mx - v.x) * (k / v.k);
    v.y = my - (my - v.y) * (k / v.k);
    v.k = k;
  } else if (e.shiftKey) { v.x -= e.deltaX || e.deltaY; } // Shift+ホイール=横スクロール(ブラウザにより deltaX に変換されて届く)
  else { v.x -= e.deltaX; v.y -= e.deltaY; }
  applyView();
}, { passive: false });

/* ---------- 起動 ---------- */
(async () => {
  const files = await refreshFiles();
  const last = localStorage.getItem('mm.last');
  const first = files.includes(last) ? last : files[0];
  if (first) await load(first);
  else { statusEl.textContent = 'vault に .md ファイルがありません(「新規」で作成)'; }
})();
