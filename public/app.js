import { parse, serialize, isMindmap, isSummary } from '/src/markdown.js';
import { Editor } from '/src/editor.js';
import { History, ownersOf } from '/src/history.js';
import { firstLink, resolveLink, pagePathFor } from '/src/links.js';

const $ = (s) => document.querySelector(s);
const svg = $('#svg'), gView = $('#view'), input = $('#edit'), statusEl = $('#status');
const banner = $('#banner'), help = $('#help'), bandEl = $('#band');

const FONT = '14px "Yu Gothic UI", Meiryo, system-ui, sans-serif';
const ctx = document.createElement('canvas').getContext('2d');
ctx.font = FONT;
const GX = 64, GY = 10, PADX = 12, PADY = 8, LH = 20, MAXW = 320, MINW = 56;
const MAX_DEPTH = 5; // リンク展開のネスト上限
const PALETTE = ['#e5484d', '#f76b15', '#d9a400', '#30a46c', '#0091ff', '#8e4ec6', '#d6409f'];
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const enc = encodeURIComponent;

/* ================= 状態 =================
 * pages : パス → ページ {path, doc, ed, mtime, unsaved, saving, saveError, conflict, timer, loading, error}
 *         ファイルごとに文書モデルは1つだけ。同じページを何か所で展開しても同じモデルを表示する。
 * history: 全ページで共有する Undo/Redo 履歴(コマンドが対象文書を保持しているため共有できる)
 * owner : ノード → 所属ページ。編集は必ず所属ページのエディタに対して行い、そのファイルだけを保存する。 */
const history = new History();
const pages = new Map();
const owner = new WeakMap();
let files = [];
const fileMeta = new Map(); // パス → {birth(作成日時), mtime}
const resolveCache = new Map(); // ファイル一覧が変わるまで、リンク解決の結果を使い回す(ファイル数が多くても描画を軽くする)
const resolve = (target, from) => {
  const k = `${from}\0${target}`;
  if (!resolveCache.has(k)) resolveCache.set(k, resolveLink(target, files, from));
  return resolveCache.get(k);
};
const S = {
  main: null, sel: null, multi: new Set(), editing: null, drag: null, floatDrag: null,
  view: { x: 60, y: 60, k: 1 }, note: '', nav: [],
};
const selNodes = () => (S.multi.size ? [...S.multi] : S.sel ? [S.sel] : []);
const pageOf = (n) => owner.get(n);

let items = []; // 現在の描画項目(描画順)。同じノードが複数箇所に表示されることがあるため、表示単位は「項目」。
const itemOf = (n) => items.find((i) => i.n === n);

/* ================= ページの読み込み =================  */
function adopt(F, content, mtime) {
  F.doc = parse(content);
  F.ed = new Editor(F.doc, history);
  F.ed.file = F;
  F.ed.onAdopt = (nodes, ed) => nodes.forEach((n) => owner.set(n, ed.file)); // ファイル間移動でノードの所属を更新する
  F.mtime = mtime;
  F.unsaved = false; F.saveError = null; F.conflict = false; F.loading = false; F.error = null;
  const reg = (ns) => ns.forEach((n) => { owner.set(n, F); reg(n.children); });
  reg(F.doc.roots);
}
async function fetchInto(F) {
  try {
    const r = await fetch(`/api/file?path=${enc(F.path)}`);
    if (!r.ok) { F.loading = false; F.error = r.status === 404 ? 'ファイルがありません' : '読み込み失敗'; return F; }
    const j = await r.json();
    adopt(F, j.content, j.mtime);
  } catch { F.loading = false; F.error = '読み込み失敗'; }
  return F;
}
function startLoad(path) { // 展開のための非同期読み込み(読み込み完了後に再描画)
  const F = { path, loading: true, doc: null, ed: null, mtime: 0 };
  pages.set(path, F);
  fetchInto(F).then(() => { if (S.main) render(); });
  return F;
}

/* ================= リンクと展開 =================  */
function expansion(res, chain) {
  if (!res) return { state: 'missing' };
  if (chain.includes(res.path)) return { state: 'cycle', path: res.path }; // A→B→A の再帰展開を防ぐ
  if (chain.length > MAX_DEPTH) return { state: 'depth', path: res.path };
  const T = pages.get(res.path) ?? startLoad(res.path);
  if (T.loading) return { state: 'loading', path: res.path };
  if (T.error || !T.doc) return { state: 'error', path: res.path };
  const root = T.doc.roots[0];
  if (!root) return { state: 'empty', path: res.path };
  return { state: 'ok', F: T, root, path: res.path };
}

/** ノードから表示項目のツリーを作る。展開中のリンクノードは、リンク先ページのルート直下の子を子として持つ。 */
function build(n, F, chain, depth, parent) {
  const link = firstLink(n.text);
  const res = link ? resolve(link.target, F.path) : null;
  const exp = n.meta.expand && link ? expansion(res, chain) : null;
  const ok = exp?.state === 'ok';
  const hideOwn = ok || exp?.state === 'loading';
  const list = ok ? exp.root.children : hideOwn ? [] : n.children; // 展開中は元ページの内容のみ表示する
  const it = { n, F, depth, parent, link, res, exp, kids: [], sums: [], nKids: list.filter((c) => !isSummary(c)).length, childParent: ok ? exp.root : n };
  if (!n.meta.fold) {
    const cF = ok ? exp.F : F, cChain = ok ? [...chain, exp.path] : chain;
    for (const c of list) (isSummary(c) ? it.sums : it.kids).push(build(c, cF, cChain, depth + 1, it));
  }
  return it;
}

/* ================= レイアウト(右展開ツリー) =================  */
function wrap(text) {
  const lines = [];
  let cur = '';
  for (const ch of text) {
    if (cur && ctx.measureText(cur + ch).width > MAXW - PADX * 2) { lines.push(cur); cur = ch; } else cur += ch;
  }
  lines.push(cur);
  return lines;
}
function measure(it, x) {
  const lines = wrap(it.n.text);
  const w = Math.max(MINW, ...lines.map((l) => ctx.measureText(l).width + PADX * 2));
  Object.assign(it, { x, w, h: lines.length * LH + PADY * 2, lines });
}
function place(it, x, top) {
  measure(it, x);
  let h;
  if (!it.kids.length) { it.y = top + it.h / 2; h = it.h; it.maxX = x + it.w; } else {
    let cy = top, first = 0, last = 0;
    it.kids.forEach((c, i) => {
      const ch = place(c, x + it.w + GX, cy);
      if (i === 0) first = c.y;
      last = c.y;
      cy += ch + GY;
    });
    it.y = (first + last) / 2;
    h = Math.max(cy - GY - top, it.h);
    it.maxX = Math.max(x + it.w, ...it.kids.map((c) => c.maxX));
  }
  for (const s of it.sums) { // 要約: 対象グループ(サブツリーを含む)の右側に括弧と要約ノードを置く
    const tb = it.kids.filter((k) => s.n.targets.includes(k.n));
    s.hidden = !tb.length;
    if (s.hidden) continue;
    const gTop = Math.min(...tb.map((t) => t.sTop)), gBottom = Math.max(...tb.map((t) => t.sBottom));
    const right = Math.max(...tb.map((t) => t.maxX));
    measure(s, right + 52);
    s.y = (gTop + gBottom) / 2;
    s.br = { x: right + 16, top: gTop, bottom: gBottom };
    s.maxX = s.x + s.w; s.sTop = s.y - s.h / 2; s.sBottom = s.y + s.h / 2;
    it.maxX = Math.max(it.maxX, s.maxX);
  }
  it.sTop = top;
  it.sBottom = top + h;
  return h;
}

/* ================= 描画 =================  */
const parsePos = (v) => {
  const m = typeof v === 'string' && /^(-?\d+),(-?\d+)$/.exec(v);
  return m ? { x: Number(m[1]), y: Number(m[2]) } : null;
};
function shift(it, dx, dy) {
  it.x += dx; it.y += dy; it.sTop += dy; it.sBottom += dy; it.maxX += dx;
  if (it.br) { it.br.x += dx; it.br.top += dy; it.br.bottom += dy; }
  [...it.kids, ...it.sums].forEach((c) => shift(c, dx, dy));
}
const isFloat = (it) => it.depth === 0 && it.F === S.main && S.main.doc.roots.indexOf(it.n) > 0;
const TAGS = {
  missing: 'リンク先が見つかりません', cycle: '↻ 循環参照のため展開しません', depth: '深さ上限のため展開しません',
  error: '読み込みに失敗しました', loading: '読み込み中…', empty: 'リンク先に見出しがありません',
};
function render() {
  items = [];
  const F0 = S.main;
  const trees = F0.doc.roots.map((r) => build(r, F0, [F0.path], 0, null));
  let top = 0;
  trees.forEach((t, i) => {
    // 2つ目以降のH1はフローティングトピック: 親とは線で結ばず、保存された位置(mm:pos)に置く
    const pos = i > 0 ? (S.floatDrag?.n === t.n ? S.floatDrag.pos : parsePos(t.n.meta.pos)) : null;
    if (pos) { const h = place(t, 0, 0); shift(t, pos.x - t.x, pos.y - t.y); void h; } else top += place(t, 0, top) + 30;
  });
  let edges = '', nodes = '';
  const colors = new Map();
  const isSel = (n) => n === S.sel || S.multi.has(n);
  const group = (it, cls, color, inner = '') => {
    const i = items.push(it) - 1;
    const text = it.lines.map((l, li) => `<text x="${PADX}" y="${PADY + LH * li + 15}">${esc(l)}</text>`).join('');
    let tip = '';
    if (it.link) {
      tip = it.res
        ? `${it.link.target} → ${it.res.path}${it.res.ambiguous ? '(同名のファイルが複数あります: ' + it.res.candidates.join(', ') + ')' : ''}\nCtrl+クリックで開く`
        : `${it.link.target}(未作成)\nCtrl+クリックで作成して開く`;
      tip = `<title>${esc(tip)}</title>`;
    }
    return `<g class="${cls}" data-i="${i}" style="--c:${color}" transform="translate(${it.x} ${it.y - it.h / 2})">${tip}<rect width="${it.w}" height="${it.h}" rx="8"/>${text}${inner}</g>`;
  };
  const draw = (it, color, pb) => {
    const n = it.n;
    colors.set(it, color);
    if (pb) {
      const x1 = pb.x + pb.w, x2 = it.x, mx = (x1 + x2) / 2;
      edges += `<path d="M${x1} ${pb.y}C${mx} ${pb.y} ${mx} ${it.y} ${x2} ${it.y}" stroke="${color}"/>`;
    }
    const cls = ['nd', it.depth === 0 && 'root', isFloat(it) && 'floating', isSel(n) && 'sel', S.drag?.nodes.has(n) && 'dim',
      it.link && (it.res ? 'link' : 'link missing'), it.F !== S.main && 'ext'].filter(Boolean).join(' ');
    let inner = '', bx = it.w + 10;
    if (it.exp) {
      const tag = it.exp.state === 'ok' ? `↳ ${it.exp.path}` : TAGS[it.exp.state];
      inner += `<text class="exttag" x="2" y="-5">${esc(tag)}</text>`;
    }
    if (it.link && it.res) { // 展開ボタン(▸/▾)。ページを開く操作(Ctrl+クリック)とは別
      inner += `<g class="fold xbtn" data-expand="1" transform="translate(${bx} ${it.h / 2})"><circle r="8"/><text text-anchor="middle" y="4">${n.meta.expand ? '▾' : '▸'}</text></g>`;
      bx += 22;
    }
    if (it.nKids && (n.meta.fold || n === S.sel)) {
      inner += `<g class="fold" data-fold="1" transform="translate(${bx} ${it.h / 2})"><circle r="8"/><text text-anchor="middle" y="4">${n.meta.fold ? it.nKids : '−'}</text></g>`;
    }
    nodes += group(it, cls, color, inner);
    it.kids.forEach((c, ci) => draw(c, it.depth === 0 ? PALETTE[ci % PALETTE.length] : color, it));
    for (const s of it.sums) {
      if (s.hidden) continue;
      const sc = colors.get(it.kids.find((k) => s.n.targets.includes(k.n))) ?? color;
      const { x, top: t, bottom: bt } = s.br, mid = (t + bt) / 2;
      edges += `<path d="M${x} ${t}Q${x + 9} ${t} ${x + 9} ${t + 9}V${mid - 9}Q${x + 9} ${mid} ${x + 18} ${mid}Q${x + 9} ${mid} ${x + 9} ${mid + 9}V${bt - 9}Q${x + 9} ${bt} ${x} ${bt}M${x + 18} ${mid}H${s.x}" stroke="${sc}"/>`;
      nodes += group(s, ['nd', 'summary', isSel(s.n) && 'sel', S.drag?.nodes.has(s.n) && 'dim', s.F !== S.main && 'ext'].filter(Boolean).join(' '), sc);
    }
  };
  trees.forEach((t) => draw(t, '#555', null));
  gView.innerHTML = `<g class="edges">${edges}</g>${nodes}`;
  applyView();
}
function applyView() {
  const { x, y, k } = S.view;
  gView.setAttribute('transform', `translate(${x} ${y}) scale(${k})`);
  if (S.editing) positionInput();
}
function ensureVisible(n) {
  const b = itemOf(n);
  if (!b) return;
  const r = svg.getBoundingClientRect(), { x, y, k } = S.view, m = 40;
  const left = x + b.x * k, right = x + (b.x + b.w) * k, top = y + (b.y - b.h / 2) * k, bottom = y + (b.y + b.h / 2) * k;
  if (left < m) S.view.x += m - left; else if (right > r.width - m) S.view.x -= right - (r.width - m);
  if (top < m) S.view.y += m - top; else if (bottom > r.height - m) S.view.y -= bottom - (r.height - m);
  applyView();
}

/* ================= 保存(ファイルごと) =================  */
function setStatus() {
  const all = [...pages.values()].filter((F) => F.doc);
  const names = (k) => all.filter((F) => F[k]).map((F) => F.path).join(', ');
  let s = '保存済み', st = 'ok';
  if (names('conflict')) { s = `外部で変更されています: ${names('conflict')}`; st = 'conflict'; }
  else if (names('saveError')) { s = `保存失敗: ${names('saveError')} クリックで再試行`; st = 'err'; }
  else if (names('saving')) { s = '保存中…'; st = 'saving'; }
  else if (names('unsaved')) { s = '未保存'; st = 'dirty'; }
  statusEl.textContent = s + (S.note ? `  ${S.note}` : '');
  statusEl.dataset.s = st;
}
function touch(F) {
  if (!F || !F.doc) return;
  F.unsaved = true;
  setStatus();
  clearTimeout(F.timer);
  F.timer = setTimeout(() => save(F), 600);
}
const touchOwners = (cmd) => ownersOf(cmd).forEach((ed) => touch(ed.file));
async function save(F, force = false) {
  clearTimeout(F.timer);
  if (!F.doc || !F.unsaved || (F.conflict && !force) || F.saving) return;
  if (S.editing && pageOf(S.editing.node) === F) { F.timer = setTimeout(() => save(F), 600); return; }
  F.saving = true;
  F.saveError = null;
  setStatus();
  const content = serialize(F.doc);
  try {
    const r = await fetch(`/api/file?path=${enc(F.path)}`, {
      method: 'PUT', body: content,
      headers: { 'x-base-mtime': String(F.mtime), ...(force ? { 'x-force': '1' } : {}) },
    });
    if (r.status === 409) { F.conflict = true; showConflict(); }
    else if (!r.ok) throw new Error(`HTTP ${r.status}`);
    else {
      F.mtime = (await r.json()).mtime;
      F.savedAt = Date.now();
      F.conflict = false;
      showConflict();
      F.unsaved = serialize(F.doc) !== content; // 保存中に編集が入っていれば未保存のまま
    }
  } catch (e) {
    F.saveError = e.message || String(e); // 失敗しても画面上の内容は保持。3秒後に再試行
    F.timer = setTimeout(() => save(F), 3000);
  }
  F.saving = false;
  setStatus();
  if (F.unsaved && !F.saveError && !F.conflict) F.timer = setTimeout(() => save(F), 300);
}
const saveAll = (force = false) => Promise.all([...pages.values()].map((F) => save(F, force)));
function showConflict() {
  const F = [...pages.values()].find((p) => p.conflict);
  if (!F) { banner.style.display = 'none'; return; }
  banner.style.display = 'block';
  banner.innerHTML = `「${esc(F.path)}」は外部で変更されました。<button id="bReload">外部の内容を読み込む(自分の未保存の変更は破棄)</button><button id="bForce">自分の内容で上書き保存</button>`;
  $('#bReload').onclick = () => reloadPage(F);
  $('#bForce').onclick = () => save(F, true);
}
statusEl.addEventListener('click', () => { [...pages.values()].forEach((F) => { if (F.saveError) save(F); }); });
window.addEventListener('beforeunload', (e) => { if ([...pages.values()].some((F) => F.unsaved)) e.preventDefault(); });

/* ================= ページの切り替え・外部変更 =================  */
const pathOf = (n, F) => {
  const p = [];
  for (let c = n; c;) { const f = F.ed.find(c); if (!f) break; p.unshift(f.index); c = f.parent; }
  return p;
};
const nodeAt = (F, p) => {
  let list = F.doc.roots, n = null;
  for (const i of p) { n = list[i]; if (!n) break; list = n.children; }
  return n || F.doc.roots[0] || null;
};
async function reloadPage(F) {
  const selPath = S.sel && pageOf(S.sel) === F ? pathOf(S.sel, F) : null;
  const hadMulti = [...S.multi].some((n) => pageOf(n) === F);
  clearTimeout(F.timer);
  const r = await fetch(`/api/file?path=${enc(F.path)}`);
  if (!r.ok) return;
  const j = await r.json();
  adopt(F, j.content, j.mtime);
  history.clear(); // 古い文書を指すUndo履歴は使えないので破棄する
  if (selPath) S.sel = nodeAt(F, selPath);
  if (hadMulti) S.multi = new Set();
  showConflict();
  setStatus();
  render();
}
async function openPage(path, push = true) {
  if (S.editing) endEdit(true);
  let F = pages.get(path);
  if (!F || !F.doc) {
    F = F ?? { path, loading: true, doc: null, ed: null, mtime: 0 };
    pages.set(path, F);
    await fetchInto(F);
    if (!F.doc) { S.note = `開けませんでした: ${path}`; setStatus(); return; }
  }
  if (push && S.main && S.main.path !== path) S.nav.push(S.main.path);
  history.clear(); // ページ移動後に、別ページの編集を取り消してしまわないようにする
  S.main = F;
  S.sel = F.doc.roots[0] ?? null; S.multi = new Set(); S.editing = null; S.drag = null;
  input.style.display = 'none';
  S.note = isMindmap(F.doc) ? '' : '※ type: mindmap が無いファイルです';
  S.floatDrag = null;
  S.view = { x: 60, y: 60, k: 1 };
  localStorage.setItem('mm.last', path);
  if (!files.includes(path)) await refreshFiles();
  fxReveal(path);
  fxRender();
  $('#backBtn').disabled = !S.nav.length;
  setStatus();
  render();
}
async function goBack() {
  while (S.nav.length) {
    const p = S.nav.pop();
    if (files.includes(p)) { await openPage(p, false); break; }
  }
  $('#backBtn').disabled = !S.nav.length;
}
async function createPage(rel) {
  const title = rel.replace(/\.md$/i, '').split('/').pop();
  const r = await fetch(`/api/file?path=${enc(rel)}`, { method: 'PUT', body: `---\ntype: mindmap\n---\n# ${title}\n` });
  if (r.status === 409) { alert('同名のファイルが既にあります'); return false; }
  if (!r.ok) { alert('作成に失敗しました'); return false; }
  await refreshFiles(rel);
  await openPage(rel);
  return true;
}
function openLink(it) {
  if (it.res) return openPage(it.res.path);
  if (confirm(`「${it.link.target}」はまだありません。作成して開きますか?`)) return createPage(pagePathFor(it.link.target));
  return null;
}
let lastFilesKey = '';
async function refreshFiles() {
  try {
    const t = await (await fetch('/api/tree')).json();
    files = t.files.map((f) => f.path);
    folders = t.folders;
    fileMeta.clear();
    t.files.forEach((f) => fileMeta.set(f.path, f));
  } catch { return files; }
  const key = `${files.join('\n')}\n--\n${folders.join('\n')}`;
  if (key !== lastFilesKey) {
    lastFilesKey = key;
    resolveCache.clear();
    for (const [p, F] of pages) if (F.error && files.includes(p)) pages.delete(p); // 作られたファイルは読み直せるようにする
    fxRender();
    if (S.main) render(); // リンクの解決結果が変わる
  }
  return files;
}
setInterval(async () => {
  await refreshFiles(); // 一覧(更新日時つき)を1回取得して、読み込み済みの全ページを確認する
  for (const F of [...pages.values()]) {
    if (!F.doc || F.saving || F.conflict || Date.now() - (F.savedAt ?? 0) < 3000) continue; // 自分の保存直後は除く
    if (drag || band || S.floatDrag || (S.editing && pageOf(S.editing.node) === F)) continue; // 操作中は次回に回す
    const mtime = fileMeta.get(F.path)?.mtime;
    if (mtime === undefined || mtime === F.mtime) continue;
    if (F.unsaved) { F.conflict = true; showConflict(); } // 未保存の編集がある → 利用者に選んでもらう
    else { await reloadPage(F); S.note = `外部の変更を反映しました: ${F.path}`; }
    setStatus();
  }
}, 2000);
/* ================= ファイルエクスプローラー(左パネル) =================
 * 開閉できるパネルにフォルダ/ファイルのツリーを表示し、新規作成・名前の変更・ドラッグでの移動ができる。
 * リネーム・移動のときは、他ファイルの [[リンク]] もサーバー側で新しい名前に書き換える。 */
const side = $('#side'), fx = $('#fx'), fxFilterEl = $('#fxFilter'), fxMenu = $('#fxMenu');
let folders = [];
const fxOpen = new Set(JSON.parse(localStorage.getItem('mm.fxopen') || '[]'));
let fxSel = null;     // 選択中の行 {path, kind: 'file'|'folder'|'root'}
let fxEdit = null;    // インライン入力中 {mode: 'rename'|'file'|'dir', path?, kind?, parent?}
let fxFilter = '';
let fxDrag = null;
const byJa = (a, b) => a.localeCompare(b, 'ja');
const dirOfPath = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const nameOfPath = (p) => p.split('/').pop();
const saveOpen = () => localStorage.setItem('mm.fxopen', JSON.stringify([...fxOpen]));
function fxReveal(path) { // 開いているファイルが見えるよう、親フォルダを開く
  let changed = false;
  for (let d = dirOfPath(path); d; d = dirOfPath(d)) if (!fxOpen.has(d)) { fxOpen.add(d); changed = true; }
  if (changed) saveOpen();
}
function fxTree() {
  const root = { dirs: new Map(), files: [] };
  const dirNode = (p) => {
    let n = root;
    if (p) for (const seg of p.split('/')) { if (!n.dirs.has(seg)) n.dirs.set(seg, { dirs: new Map(), files: [] }); n = n.dirs.get(seg); }
    return n;
  };
  folders.forEach(dirNode);
  files.forEach((f) => dirNode(dirOfPath(f)).files.push(f));
  return root;
}
function fxRow(kind, path, depth, label) {
  const pad = `padding-left:${8 + depth * 14}px`;
  if (fxEdit?.mode === 'rename' && fxEdit.path === path) return `<div class="fx-row" style="${pad}"><input class="fx-input" value="${esc(label)}"></div>`;
  const cls = ['fx-row', kind, kind === 'file' && S.main?.path === path && 'cur', fxSel?.path === path && fxSel.kind === kind && 'sel'].filter(Boolean).join(' ');
  const mark = kind === 'folder' ? (fxOpen.has(path) ? '▾ ' : '▸ ') : '';
  return `<div class="${cls}" ${kind === 'root' ? '' : 'draggable="true"'} data-kind="${kind}" data-path="${esc(path)}" style="${pad}" title="${esc(path)}">${mark}${esc(label)}</div>`;
}
function fxRender() {
  if (!fx) return;
  const out = [];
  const q = fxFilter.trim().toLowerCase();
  if (q) { // 絞り込み中は、一致するファイルをパス付きで一覧表示する
    files.filter((f) => f.toLowerCase().includes(q)).sort(byJa).forEach((f) => out.push(fxRow('file', f, 0, f.replace(/\.md$/i, ''))));
    if (!out.length) out.push('<div class="fx-empty">一致するファイルがありません</div>');
  } else {
    out.push(fxRow('root', '', 0, '(ルート)'));
    const newRow = (depth) => `<div class="fx-row" style="padding-left:${8 + depth * 14}px"><input class="fx-input" placeholder="${fxEdit.mode === 'dir' ? 'フォルダ名' : 'ファイル名(例: 分析/手法)'}"></div>`;
    const walk = (node, base, depth) => {
      if (fxEdit && fxEdit.mode !== 'rename' && fxEdit.parent === base) out.push(newRow(depth));
      for (const d of [...node.dirs.keys()].sort(byJa)) {
        const p = base ? `${base}/${d}` : d;
        out.push(fxRow('folder', p, depth, d));
        if (fxOpen.has(p)) walk(node.dirs.get(d), p, depth + 1);
      }
      for (const f of [...node.files].sort(byJa)) out.push(fxRow('file', f, depth, nameOfPath(f).replace(/\.md$/i, '')));
    };
    walk(fxTree(), '', 1);
  }
  fx.innerHTML = out.join('');
  const inp = fx.querySelector('.fx-input');
  if (inp) {
    inp.focus();
    inp.select();
    inp.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter') { e.preventDefault(); fxCommit(inp.value); }
      else if (e.key === 'Escape') { fxEdit = null; fxRender(); }
    });
    inp.addEventListener('blur', () => { if (fxEdit && document.contains(inp)) { fxEdit = null; fxRender(); } });
  }
}
const fxTargetDir = () => (fxSel ? (fxSel.kind === 'folder' ? fxSel.path : fxSel.kind === 'file' ? dirOfPath(fxSel.path) : '') : S.main ? dirOfPath(S.main.path) : '');
function fxStartCreate(mode) {
  const parent = fxTargetDir();
  if (parent) { fxOpen.add(parent); fxReveal(parent); saveOpen(); }
  fxFilter = ''; fxFilterEl.value = '';
  fxEdit = { mode, parent };
  fxRender();
}
function fxStartRename() {
  if (!fxSel || fxSel.kind === 'root') return;
  fxEdit = { mode: 'rename', path: fxSel.path, kind: fxSel.kind };
  fxRender();
}
async function fxCommit(value) {
  const e = fxEdit;
  fxEdit = null;
  value = value.trim();
  if (!value) { fxRender(); return; }
  if (e.mode === 'file') {
    await createPage((e.parent ? `${e.parent}/` : '') + value.replace(/\.md$/i, '') + '.md');
  } else if (e.mode === 'dir') {
    const rel = (e.parent ? `${e.parent}/` : '') + value;
    const r = await fetch(`/api/mkdir?path=${enc(rel)}`, { method: 'POST' });
    if (r.status === 409) alert('同じ名前のフォルダ/ファイルが既にあります');
    else if (!r.ok) alert('フォルダを作成できませんでした');
    else { fxOpen.add(rel); fxReveal(rel); saveOpen(); fxSel = { path: rel, kind: 'folder' }; await refreshFiles(); }
    fxRender();
  } else {
    if (/[\\/]/.test(value)) { alert('名前に / や \\ は使えません(移動はドラッグで行います)'); fxRender(); return; }
    const nn = e.kind === 'file' ? `${value.replace(/\.md$/i, '')}.md` : value;
    const dir = dirOfPath(e.path);
    await movePath(e.path, dir ? `${dir}/${nn}` : nn, e.kind);
  }
}
/** ファイル/フォルダの名前変更・移動。他ファイルのリンクはサーバー側で書き換えられる。 */
async function movePath(from, to, kind) {
  if (from === to) { fxRender(); return false; }
  await saveAll(); // 未保存の編集を先に書き出す(古い内容でリンクを書き換えないため)
  const r = await fetch(`/api/rename?from=${enc(from)}&to=${enc(to)}`, { method: 'POST' });
  if (r.status === 409) { alert('同じ名前のファイル/フォルダが既にあります'); fxRender(); return false; }
  if (!r.ok) { alert('名前の変更・移動に失敗しました'); fxRender(); return false; }
  const j = await r.json();
  for (const [o, n] of Object.entries(j.mapping)) { // 読み込み済みページ・履歴のパスを付け替える
    const F = pages.get(o);
    if (F) { pages.delete(o); F.path = n; pages.set(n, F); }
    S.nav = S.nav.map((x) => (x === o ? n : x));
    if (localStorage.getItem('mm.last') === o) localStorage.setItem('mm.last', n);
  }
  if (kind === 'folder') { // 開閉状態も付け替える
    for (const o of [...fxOpen]) if (o === from || o.startsWith(`${from}/`)) { fxOpen.delete(o); fxOpen.add(to + o.slice(from.length)); }
    saveOpen();
  }
  fxReveal(to);
  fxSel = { path: to, kind };
  await refreshFiles();
  for (const p of j.updated) { const F = pages.get(p); if (F?.doc && !F.unsaved) await reloadPage(F); }
  flash(j.updated.length ? `名前を変更しました(${j.updated.length}件のファイルのリンクを更新)` : '名前を変更しました');
  fxRender();
  if (S.main) render();
  $('#backBtn').disabled = !S.nav.length;
  return true;
}
function fxMenuShow(x, y, row) {
  const items = [['新規ファイル', () => fxStartCreate('file')], ['新規フォルダ', () => fxStartCreate('dir')]];
  if (row && row.dataset.kind !== 'root') items.push(['名前の変更 (F2)', fxStartRename]);
  fxMenu.innerHTML = items.map(([l], i) => `<div class="fx-mi" data-i="${i}">${l}</div>`).join('');
  fxMenu.style.left = `${x}px`; fxMenu.style.top = `${y}px`; fxMenu.style.display = 'block';
  fxMenu.onclick = (e) => { const d = e.target.closest('.fx-mi'); fxMenu.style.display = 'none'; if (d) items[Number(d.dataset.i)][1](); };
}
document.addEventListener('click', (e) => { if (!e.target.closest('#fxMenu')) fxMenu.style.display = 'none'; });
fx.addEventListener('click', (e) => {
  const row = e.target.closest('.fx-row[data-kind]');
  if (!row) return;
  const kind = row.dataset.kind, p = row.dataset.path;
  fxSel = { path: p, kind };
  if (kind === 'folder') { if (fxOpen.has(p)) fxOpen.delete(p); else fxOpen.add(p); saveOpen(); fxRender(); }
  else if (kind === 'file') { fxRender(); fx.blur(); openPage(p); } // 開いたら、キー操作がマップに効くようフォーカスを外す
  else fxRender();
});
fx.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  const row = e.target.closest('.fx-row[data-kind]');
  if (row) fxSel = { path: row.dataset.path, kind: row.dataset.kind };
  fxRender();
  fxMenuShow(e.clientX, e.clientY, row);
});
fx.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT') return;
  if (e.key === 'F2') { e.preventDefault(); fxStartRename(); }
  else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') { e.preventDefault(); toggleSide(); }
});
// ---- ドラッグ&ドロップで移動(フォルダ行・ルート行・空白に落とす) ----
const fxDropDest = (e) => {
  if (!fxDrag) return null;
  const row = e.target.closest?.('.fx-row[data-kind]');
  const dest = !row || row.dataset.kind === 'root' ? '' : row.dataset.kind === 'folder' ? row.dataset.path : dirOfPath(row.dataset.path);
  if (dest === dirOfPath(fxDrag.path)) return null; // 元と同じ場所
  if (fxDrag.kind === 'folder' && (dest === fxDrag.path || dest.startsWith(`${fxDrag.path}/`))) return null; // 自分の中へは移動できない
  return dest;
};
const fxClearDrop = () => fx.querySelectorAll('.drop').forEach((n) => n.classList.remove('drop'));
fx.addEventListener('dragstart', (e) => {
  const row = e.target.closest('.fx-row[draggable]');
  if (!row) return;
  fxDrag = { path: row.dataset.path, kind: row.dataset.kind };
  e.dataTransfer.setData('text/plain', row.dataset.path);
  e.dataTransfer.effectAllowed = 'move';
});
fx.addEventListener('dragover', (e) => {
  const dest = fxDropDest(e);
  fxClearDrop();
  if (dest === null) return;
  e.preventDefault();
  (fx.querySelector(`.fx-row[data-kind="${dest ? 'folder' : 'root'}"][data-path="${CSS.escape(dest)}"]`) ?? fx).classList.add('drop');
});
fx.addEventListener('dragleave', (e) => { if (!fx.contains(e.relatedTarget)) fxClearDrop(); });
fx.addEventListener('drop', (e) => {
  const dest = fxDropDest(e);
  fxClearDrop();
  if (dest === null) return;
  e.preventDefault();
  const d = fxDrag;
  fxDrag = null;
  movePath(d.path, (dest ? `${dest}/` : '') + nameOfPath(d.path), d.kind);
});
fx.addEventListener('dragend', () => { fxDrag = null; fxClearDrop(); });
fxFilterEl.addEventListener('input', () => { fxFilter = fxFilterEl.value; fxRender(); });
function toggleSide() { side.classList.toggle('closed'); localStorage.setItem('mm.fxclosed', side.classList.contains('closed') ? '1' : '0'); }
if (localStorage.getItem('mm.fxclosed') === '1') side.classList.add('closed');
$('#fxBtn').addEventListener('click', toggleSide);
$('#fxNewFile').addEventListener('click', () => fxStartCreate('file'));
$('#fxNewDir').addEventListener('click', () => fxStartCreate('dir'));
$('#helpBtn').addEventListener('click', () => help.showModal());
$('#backBtn').addEventListener('click', goBack);

/* ================= 編集操作 =================  */
function select(n) { S.sel = n; S.multi = new Set(); render(); if (n) ensureVisible(n); }
function setSelection(set, primary) {
  S.multi = set.size > 1 ? set : new Set();
  S.sel = set.has(primary) ? primary : ([...set][0] ?? null);
  render();
}
function pruneSel() {
  const alive = (n) => !!pageOf(n)?.ed.find(n);
  S.multi = new Set([...S.multi].filter(alive));
  if (S.multi.size < 2) S.multi = new Set();
  if (!S.sel || !alive(S.sel)) S.sel = [...S.multi][0] ?? S.main.doc.roots[0] ?? null;
}
function groupByPage(nodes) {
  const g = new Map();
  for (const n of nodes) { const F = pageOf(n); if (F) g.set(F, [...(g.get(F) ?? []), n]); }
  return g;
}
function flash(msg) {
  S.note = msg;
  setStatus();
  setTimeout(() => { if (S.note === msg) { S.note = ''; setStatus(); } }, 3500);
}
function mutate(F, fn) { const r = fn(); touch(F); render(); return r; }
function addChildTo(n) {
  const parent = itemOf(n)?.childParent ?? n; // 展開中のリンクノードなら、リンク先ページのルートに追加する
  const F = pageOf(parent);
  const c = F.ed.addChild(parent);
  owner.set(c, F);
  touch(F);
  startEdit(c, true);
}
function addSiblingOf(n) {
  const F = pageOf(n);
  const s = F.ed.addSibling(n);
  if (!s) return;
  owner.set(s, F);
  touch(F);
  startEdit(s, true);
}
function deleteSelected() {
  const groups = groupByPage(selNodes());
  let next = null, done = 0;
  for (const [F, nodes] of groups) {
    const r = F.ed.removeMany(nodes);
    if (r) { next = r; done++; touch(F); }
  }
  if (!done) return;
  if (done > 1) history.merge(done); // 複数ファイルにまたがる削除も、1回のUndoで戻す
  S.multi = new Set();
  S.sel = next;
  render();
  ensureVisible(next);
}
function addFloatingAt(x, y) {
  const F = S.main;
  const n = F.ed.addFloating('', { x: x - 30, y });
  owner.set(n, F);
  touch(F);
  startEdit(n, true);
}
function toggleExpand(n) {
  const it = itemOf(n);
  if (!it?.link) return;
  if (!it.res) { flash('リンク先がありません(Ctrl+クリックで作成できます)'); return; }
  mutate(pageOf(n), () => pageOf(n).ed.toggleExpand(n));
}
function makeSummary() {
  const nodes = selNodes();
  const groups = groupByPage(nodes);
  const F = groups.size === 1 ? [...groups.keys()][0] : null;
  const dup = F?.ed.existingSummary(nodes);
  if (dup) { flash('同じ範囲の要約が既にあります。既存の要約を編集します'); startEdit(dup); return; } // 同じ箇所の要約は1つだけ
  const s = F ? F.ed.createSummary(nodes) : null;
  if (!s) { flash('要約は、同じ親を持つノードを選んでから作成してください'); return; }
  owner.set(s, F);
  touch(F);
  startEdit(s, true);
}
$('#sumBtn').addEventListener('click', makeSummary);
function doUndoRedo(redo) {
  const c = redo ? history.redo() : history.undo();
  if (!c) return;
  touchOwners(c);
  pruneSel();
  render();
}

function startEdit(n, isNew = false) {
  S.sel = n;
  S.multi = new Set();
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
  const n = S.editing.node, b = itemOf(n);
  if (!b) return;
  const { x, y, k } = S.view;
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
  acHide();
  input.blur(); // フォーカスを残すと、次のキー操作が画面側に届かない
  const text = input.value.replace(/[\r\n]+/g, ' ');
  const F = pageOf(e.node);
  if (e.isNew && (!commit || text.trim() === '')) {
    const parent = F.ed.find(e.node)?.parent ?? null;
    history.undo(); // 空の新規ノードは作らない
    S.sel = e.node.targets?.[0] ?? parent ?? S.main.doc.roots[0] ?? null;
    touch(F); render();
    return null;
  }
  if (commit && text !== e.old && text.trim() !== '') {
    F.ed.setText(e.node, text);
    if (e.isNew) history.merge(2); // 「追加+入力」を1回のUndoにまとめる
    touch(F);
  }
  render();
  return e.node;
}
/* ---- [[ の補完: "[[" を入力すると "]]" を補い、作成日時の新しいファイル順の候補を表示する ---- */
const acEl = $('#ac');
let ac = { open: false, items: [], idx: 0 };
const baseName = (p) => p.replace(/\.md$/i, '').split('/').pop();
function linkNameOf(p) { // ファイル名が一意ならファイル名だけ、重複するならパス(拡張子なし)で書く
  const b = baseName(p).toLowerCase();
  return files.filter((f) => baseName(f).toLowerCase() === b).length > 1 ? p.replace(/\.md$/i, '') : baseName(p);
}
function acContext() { // カーソルが「閉じていない [[ 」の中にあるとき、入力済みの検索語を返す
  const v = input.value, pos = input.selectionStart;
  const before = v.slice(0, pos), i = before.lastIndexOf('[[');
  if (i < 0) return null;
  const between = before.slice(i + 2);
  if (/[\]\[|#]/.test(between)) return null;
  return { start: i + 2, query: between };
}
function acHide() { ac.open = false; acEl.style.display = 'none'; acEl.innerHTML = ''; }
function acPaint() {
  const fmt = (t) => (t ? new Date(t).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
  acEl.innerHTML = ac.items.map((f, i) => `<div class="ac-item${i === ac.idx ? ' sel' : ''}" data-i="${i}"><span>${esc(linkNameOf(f))}${f.includes('/') ? `<small> ${esc(f)}</small>` : ''}</span><small>${fmt(fileMeta.get(f)?.birth)}</small></div>`).join('');
  acEl.querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
}
function acRefresh() {
  const c = acContext();
  if (!c || !S.editing) { acHide(); return; }
  const q = c.query.trim().toLowerCase();
  const items = files
    .filter((f) => !q || f.toLowerCase().includes(q))
    .sort((a, b) => (fileMeta.get(b)?.birth ?? 0) - (fileMeta.get(a)?.birth ?? 0) || a.localeCompare(b, 'ja')) // 直近に作成されたファイルが先頭
    .slice(0, 8);
  if (!items.length) { acHide(); return; }
  ac = { open: true, items, idx: Math.min(ac.idx, items.length - 1) };
  acEl.style.display = 'block';
  acEl.style.left = input.style.left;
  acEl.style.top = `${parseFloat(input.style.top) + parseFloat(input.style.height) + 2}px`;
  acPaint();
}
function acAccept(i) {
  const c = acContext();
  if (!c) return;
  const name = linkNameOf(ac.items[i]), v = input.value, pos = input.selectionStart;
  const after = v.slice(pos);
  input.value = `${v.slice(0, c.start)}${name}]]${after.startsWith(']]') ? after.slice(2) : after}`;
  const caret = c.start + name.length + 2;
  input.setSelectionRange(caret, caret);
  acHide();
}
acEl.addEventListener('mousedown', (e) => { // 入力欄からフォーカスを奪わずに選ぶ
  e.preventDefault();
  const d = e.target.closest('.ac-item');
  if (d) acAccept(Number(d.dataset.i));
});
input.addEventListener('input', (e) => {
  if (e.isComposing) return;
  const v = input.value, pos = input.selectionStart;
  if (e.inputType === 'insertText' && e.data === '[' && v.slice(pos - 2, pos) === '[[' && v.slice(pos, pos + 2) !== ']]') {
    input.value = `${v.slice(0, pos)}]]${v.slice(pos)}`;
    input.setSelectionRange(pos, pos);
  }
  ac.idx = 0;
  acRefresh();
});
input.addEventListener('compositionend', () => { ac.idx = 0; acRefresh(); });
input.addEventListener('click', () => acRefresh());
input.addEventListener('keyup', (e) => { if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) acRefresh(); });

input.addEventListener('keydown', (e) => {
  if (e.isComposing || e.keyCode === 229) return; // IME変換中は何もしない
  e.stopPropagation();
  if (ac.open) { // 候補の表示中は、矢印・Enter・Tab・Esc は候補の操作に使う
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      ac.idx = (ac.idx + (e.key === 'ArrowDown' ? 1 : -1) + ac.items.length) % ac.items.length;
      acPaint();
      return;
    }
    if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); acAccept(ac.idx); return; }
    if (e.key === 'Escape') { e.preventDefault(); acHide(); return; }
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { // IME入力中でも使える [[]] の挿入
    e.preventDefault();
    const v = input.value, a = input.selectionStart, b = input.selectionEnd;
    input.value = `${v.slice(0, a)}[[]]${v.slice(b)}`;
    input.setSelectionRange(a + 2, a + 2);
    ac.idx = 0;
    acRefresh();
    return;
  }
  if (e.key === 'Enter') { e.preventDefault(); const n = endEdit(true); if (n) { S.sel = n; render(); } }
  else if (e.key === 'Escape') { e.preventDefault(); endEdit(false); }
  else if (e.key === 'Tab') {
    e.preventDefault();
    const n = endEdit(true);
    if (n && !isSummary(n)) addChildTo(n);
  }
});
input.addEventListener('blur', () => { if (S.editing) endEdit(true); });

/* ---- 矢印キー: 表示されているツリー(展開内容を含む)に沿って移動する ---- */
function navigate(n, dir) {
  const it = itemOf(n);
  if (!it) return n;
  if (isSummary(n)) {
    if (dir !== 'left') return n;
    return n.targets.find((t) => itemOf(t)) ?? it.parent?.n ?? n;
  }
  if (dir === 'left') return it.parent?.n ?? n;
  if (dir === 'right') return it.kids[0]?.n ?? n;
  const flat = items.filter((i) => !isSummary(i.n));
  const i = flat.indexOf(it), step = dir === 'up' ? -1 : 1;
  for (let j = i + step; j >= 0 && j < flat.length; j += step) if (flat[j].depth === it.depth) return flat[j].n;
  return n;
}

/* ================= キーボード =================  */
let spaceDown = false, spaceUsed = false;
document.addEventListener('keydown', (e) => {
  if (e.isComposing || e.keyCode === 229) return;
  const tag = e.target.tagName;
  if (S.editing || tag === 'SELECT' || tag === 'INPUT' || tag === 'TEXTAREA' || e.target.closest?.('#side') || help.open || !S.main) return;
  if (drag) { if (e.key === 'Escape') { e.preventDefault(); cancelDrag(); } return; }
  if (press?.float) { if (e.key === 'Escape') { e.preventDefault(); S.floatDrag = null; press = null; render(); } return; }
  const n = S.sel, mod = e.ctrlKey || e.metaKey;
  const stop = () => e.preventDefault();
  if (e.altKey && e.key === 'ArrowLeft') { stop(); goBack(); return; }
  if (mod) {
    const k = e.key.toLowerCase();
    if (k === 'z') { stop(); doUndoRedo(e.shiftKey); }
    else if (k === 'y') { stop(); doUndoRedo(true); }
    else if (k === 's') { stop(); saveAll(true); }
    else if (k === '0') { stop(); S.view = { x: 60, y: 60, k: 1 }; applyView(); }
    else if (k === 'a') { stop(); const all = items.map((i) => i.n); setSelection(new Set(all), all[0]); }
    else if (e.key === ']') { stop(); makeSummary(); }
    else if (k === 'b') { stop(); toggleSide(); }
    else if (e.key === 'Enter') { stop(); const it = n && itemOf(n); if (it?.link) openLink(it); }
    return;
  }
  if (e.key === ' ') { // Space: 押している間はパン用、離したときにドラッグしていなければ編集開始
    stop();
    if (!e.repeat) { spaceDown = true; spaceUsed = false; svg.style.cursor = 'grab'; }
    return;
  }
  if (e.key === 'F1') { stop(); help.showModal(); return; }
  if (e.key === 'Escape') { S.sel = null; S.multi = new Set(); render(); return; }
  if (!n) { if (e.key.startsWith('Arrow') || e.key === 'Tab') { stop(); select(S.main.doc.roots[0]); } return; }
  switch (e.key) {
    case 'Tab': stop(); if (!isSummary(n)) addChildTo(n); break;
    case 'Enter': stop(); addSiblingOf(n); break;
    case 'F2': stop(); startEdit(n); break;
    case 'ArrowUp': stop(); select(navigate(n, 'up')); break;
    case 'ArrowDown': stop(); select(navigate(n, 'down')); break;
    case 'ArrowLeft': stop(); select(navigate(n, 'left')); break;
    case 'ArrowRight': stop(); select(navigate(n, 'right')); break;
    case 'Delete': case 'Backspace': stop(); deleteSelected(); break;
    case '/': stop(); mutate(pageOf(n), () => pageOf(n).ed.toggleFold(n)); break;
    case 'e': case 'E': stop(); toggleExpand(n); break;
    default:
  }
});
document.addEventListener('keyup', (e) => {
  if (e.key !== ' ' || !spaceDown) return;
  spaceDown = false;
  svg.style.cursor = '';
  if (!spaceUsed && !S.editing && !drag && S.sel && !help.open) startEdit(S.sel);
});
window.addEventListener('blur', () => { spaceDown = false; svg.style.cursor = ''; });

/* ================= マウス =================  */
let pan = null;      // Space+ドラッグ / 中ボタンドラッグによるパン
let press = null;    // ノード上で押下中(5px動いたらドラッグ開始)
let drag = null;     // ドラッグ中のノード移動
let ov = null;       // ドラッグ中の表示用オーバーレイ
let band = null;     // 空白ドラッグによる範囲選択
let lastClick = { n: null, t: 0 };
let lastBlank = null;
const NS = 'http://www.w3.org/2000/svg';
const subtreeSet = (n, o = new Set()) => { o.add(n); n.children.forEach((c) => subtreeSet(c, o)); return o; };
const toView = (e) => {
  const r = svg.getBoundingClientRect();
  return { x: (e.clientX - r.left - S.view.x) / S.view.k, y: (e.clientY - r.top - S.view.y) / S.view.k };
};
const ZONE_LABEL = { child: '子ノードにする', before: '前に挿入', after: '後ろに挿入' };

/**
 * ドロップ位置の計画。同じファイル内は planDropMany、別ファイルへは移動先側の規則(planTarget)で決める。
 * 移動元が複数ファイルにまたがる選択は移動しない(どのファイルの何が動くか分かりにくく、意図しない変更になりやすい)。
 */
function planFor(nodes, tgtItem, zone) {
  const tgt = zone === 'child' && tgtItem.exp?.state === 'ok' ? tgtItem.exp.root : tgtItem.n; // 展開中のリンクへの「子」はリンク先ページに入る
  const dst = pageOf(tgt);
  if (!dst) return null;
  const groups = groupByPage(nodes);
  if (groups.size !== 1) return { cross: true, why: '複数ファイルのノードをまとめて移動することはできません' };
  const src = [...groups.keys()][0];
  const tops = new Set(src.ed.topLevel(nodes).filter((n) => !isSummary(n)));
  if (!tops.size) return null;
  // 移動するノードの中(展開したリンク先の内側を含む、表示上の子孫)へは移動できない。
  // 表示上の親をたどって確認することで、リンクを経由した「親ノードを子ノードへ移動」も防ぐ。
  for (let it = tgtItem; it; it = it.parent) if (tops.has(it.n)) return null;
  if (src === dst) {
    const plan = dst.ed.planDropMany(nodes, tgt, zone);
    return plan ? { ...plan, F: dst, src } : null;
  }
  const plan = dst.ed.planTarget(tgt, zone);
  return plan ? { ...plan, F: dst, src } : null;
}
function startDrag() {
  const movers = S.multi.has(press.n) ? [...S.multi] : [press.n];
  const dim = new Set();
  let count = 0;
  for (const [F, nodes] of groupByPage(movers)) {
    for (const t of F.ed.topLevel(nodes).filter((x) => !isSummary(x))) { subtreeSet(t, dim); count++; }
  }
  if (!count) { press = null; return; }
  drag = { n: press.n, item: press.item, nodes: movers, count, off: press.off, plan: null, target: null };
  S.drag = { nodes: dim }; // 移動元(子孫ごと)を薄く表示
  render();
  ov = document.createElementNS(NS, 'g');
  ov.setAttribute('pointer-events', 'none');
  gView.appendChild(ov);
  svg.classList.add('dragging');
}
function updateDrag(e) {
  const p = toView(e), b0 = drag.item;
  const target = items.find((b) => p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y - b.h / 2 && p.y <= b.y + b.h / 2) ?? null;
  let plan = null;
  if (target) {
    plan = planFor(drag.nodes, target, dropZone((p.y - (target.y - target.h / 2)) / target.h));
  }
  drag.target = target; drag.plan = plan && !plan.cross ? plan : null;
  let h = '';
  if (target && drag.plan) {
    if (plan.zone === 'child') h += `<rect x="${target.x - 4}" y="${target.y - target.h / 2 - 4}" width="${target.w + 8}" height="${target.h + 8}" rx="11" fill="none" stroke="#0b6bcb" stroke-width="3" stroke-dasharray="6 4"/>`;
    else { const ly = plan.zone === 'before' ? target.y - target.h / 2 - GY / 2 : target.y + target.h / 2 + GY / 2; h += `<line x1="${target.x}" x2="${target.x + target.w}" y1="${ly}" y2="${ly}" stroke="#0b6bcb" stroke-width="4" stroke-linecap="round"/>`; }
  }
  const lines = b0.lines.map((l, li) => `<text x="${PADX}" y="${PADY + LH * li + 15}">${esc(l)}</text>`).join('');
  h += `<g class="nd ghost" style="--c:#0b6bcb" opacity=".85" transform="translate(${p.x - drag.off.x} ${p.y - drag.off.y})"><rect width="${b0.w}" height="${b0.h}" rx="8"/>${lines}</g>`;
  const cnt = drag.count > 1 ? ` (${drag.count}件)` : '';
  let label = '';
  if (target) {
    label = drag.plan ? ZONE_LABEL[plan.zone] + cnt + (plan.src !== plan.F ? ` → ${plan.F.path}` : '') : plan?.cross ? plan.why : '移動できません';
  }
  if (label) h += `<text class="dlabel" x="${p.x + 14}" y="${p.y + 28}">${esc(label)}</text>`;
  ov.innerHTML = h;
  svg.style.cursor = target && !drag.plan ? 'not-allowed' : '';
}
const dropZone = (relY) => (relY < 0.25 ? 'before' : relY > 0.75 ? 'after' : 'child');
function endDragState() {
  drag = null; press = null; ov = null; S.drag = null;
  svg.classList.remove('dragging');
  svg.style.cursor = '';
}
function cancelDrag() { endDragState(); render(); }
function finishDrag() {
  const { nodes, plan } = drag;
  endDragState();
  if (!plan) { render(); return; } // 空白や不可の場所へのドロップは何も変更しない
  const moved = plan.src === plan.F
    ? plan.F.ed.moveMany(nodes, plan.parent, plan.index)
    : plan.src.ed.moveManyTo(nodes, plan.F.ed, plan.parent, plan.index); // 移動元・移動先の両方を1つのUndoで変更
  if (moved) {
    touch(plan.src); touch(plan.F);
    setSelection(new Set(moved), moved[0]);
    ensureVisible(moved[0]);
    if (plan.src !== plan.F) flash(`${plan.src.path} から ${plan.F.path} へ移動しました`);
  } else render();
}
function updateBand(e) {
  const dx = e.clientX - band.x0, dy = e.clientY - band.y0;
  if (!band.moved && Math.hypot(dx, dy) < 4) return;
  band.moved = true;
  const pr = svg.parentElement.getBoundingClientRect();
  const l = Math.min(band.x0, e.clientX), t = Math.min(band.y0, e.clientY), w = Math.abs(dx), h = Math.abs(dy);
  Object.assign(bandEl.style, { display: 'block', left: `${l - pr.left}px`, top: `${t - pr.top}px`, width: `${w}px`, height: `${h}px` });
  const a = toView({ clientX: l, clientY: t }), c = toView({ clientX: l + w, clientY: t + h });
  const hits = new Set(band.base);
  for (const b of items) if (b.x <= c.x && b.x + b.w >= a.x && b.y - b.h / 2 <= c.y && b.y + b.h / 2 >= a.y) hits.add(b.n);
  const key = [...hits].map((n) => items.findIndex((i) => i.n === n)).join(',');
  if (key !== band.key) { band.key = key; setSelection(hits, [...hits][0]); }
}
function startPan(e) {
  pan = { x: e.clientX, y: e.clientY, vx: S.view.x, vy: S.view.y };
  svg.setPointerCapture(e.pointerId);
  svg.classList.add('panning');
}

svg.addEventListener('mousedown', (e) => e.preventDefault()); // 既定のフォーカス移動を止める(編集欄がすぐ閉じる問題の原因)
svg.addEventListener('pointerdown', (e) => {
  if (e.button === 2) return;
  if (S.editing) endEdit(true);
  document.activeElement?.blur?.(); // エクスプローラー等にフォーカスが残っていると、マップのキー操作が効かない
  if (e.button === 1 || spaceDown) { spaceUsed = true; startPan(e); return; }
  const g = e.target.closest('.nd');
  if (g) {
    const it = items[Number(g.dataset.i)], n = it.n;
    if (e.target.closest('[data-expand]')) { S.sel = n; toggleExpand(n); return; }
    if (e.target.closest('[data-fold]')) { S.sel = n; mutate(pageOf(n), () => pageOf(n).ed.toggleFold(n)); return; }
    if ((e.ctrlKey || e.metaKey) && it.link) { lastClick = { n: null, t: 0 }; S.sel = n; openLink(it); return; } // Ctrl+クリック: リンク先ページを開く
    if (e.ctrlKey || e.metaKey || e.shiftKey) { // 選択の追加・解除
      const cur = new Set(selNodes());
      if (cur.has(n)) cur.delete(n); else cur.add(n);
      lastClick = { n: null, t: 0 };
      setSelection(cur, n);
      return;
    }
    const now = Date.now(); // 描画で要素が作り直されるため、dblclickイベントに頼らず自前で判定
    if (lastClick.n === n && now - lastClick.t < 500) { lastClick = { n: null, t: 0 }; startEdit(n); return; }
    lastClick = { n, t: now };
    const inGroup = S.multi.size > 1 && S.multi.has(n);
    if (inGroup) { S.sel = n; render(); } else setSelection(new Set([n]), n); // 選択済みグループ上の押下は、ドラッグに備えて選択を保つ
    if (isFloat(it)) { // フローティングトピックは、階層移動ではなく位置の移動になる
      press = { n, item: it, float: true, x: e.clientX, y: e.clientY, p0: toView(e), start: { x: it.x, y: it.y } };
      svg.setPointerCapture(e.pointerId);
      return;
    }
    const f = pageOf(n)?.ed.find(n);
    if (f?.parent && !isSummary(n)) { // 主ページのルートと要約はドラッグ移動できない
      const p = toView(e), it2 = itemOf(n);
      press = { n, item: it2, x: e.clientX, y: e.clientY, collapse: inGroup, off: { x: p.x - it2.x, y: p.y - (it2.y - it2.h / 2) } };
      svg.setPointerCapture(e.pointerId);
    }
    return;
  }
  const nowB = Date.now(); // 何もない所のダブルクリック → フローティングトピックを追加
  if (lastBlank && nowB - lastBlank.t < 500 && Math.hypot(e.clientX - lastBlank.x, e.clientY - lastBlank.y) < 8) {
    lastBlank = null;
    const p = toView(e);
    addFloatingAt(p.x, p.y);
    return;
  }
  lastBlank = { t: nowB, x: e.clientX, y: e.clientY };
  band = { x0: e.clientX, y0: e.clientY, base: e.ctrlKey || e.metaKey || e.shiftKey ? new Set(selNodes()) : new Set(), moved: false, key: '' };
  svg.setPointerCapture(e.pointerId);
});
svg.addEventListener('pointermove', (e) => {
  if (press?.float) {
    if (!press.moved && Math.hypot(e.clientX - press.x, e.clientY - press.y) <= 5) return;
    press.moved = true;
    const p = toView(e);
    S.floatDrag = { n: press.n, pos: { x: press.start.x + p.x - press.p0.x, y: press.start.y + p.y - press.p0.y } };
    render();
    return;
  }
  if (press && !drag && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 5) { press.moved = true; startDrag(); }
  if (drag) { updateDrag(e); return; }
  if (band) { updateBand(e); return; }
  if (pan) {
    S.view.x = pan.vx + e.clientX - pan.x;
    S.view.y = pan.vy + e.clientY - pan.y;
    applyView();
  }
});
svg.addEventListener('pointerup', () => {
  if (press?.float) {
    const fd = S.floatDrag;
    S.floatDrag = null;
    if (press.moved && fd) { const F = pageOf(fd.n); F.ed.setPos(fd.n, fd.pos); touch(F); }
    press = null;
    render();
    return;
  }
  if (drag) { finishDrag(); return; }
  if (press?.collapse && !press.moved) setSelection(new Set([press.n]), press.n); // グループ上の単なるクリックは単独選択に戻す
  press = null;
  if (band) {
    bandEl.style.display = 'none';
    if (!band.moved && !band.base.size) { S.sel = null; S.multi = new Set(); render(); } // 空白クリックで選択解除
    band = null;
  }
  pan = null;
  svg.classList.remove('panning');
});
svg.addEventListener('pointercancel', () => {
  if (S.floatDrag) { S.floatDrag = null; render(); }
  if (drag) cancelDrag();
  press = null; pan = null; band = null;
  bandEl.style.display = 'none';
  svg.classList.remove('panning');
});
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

/* ================= 起動 =================  */
(async () => {
  await refreshFiles();
  const last = localStorage.getItem('mm.last');
  const first = files.includes(last) ? last : files[0];
  if (first) await openPage(first, false);
  else statusEl.textContent = 'vault に .md ファイルがありません(「新規」で作成)';
})();
