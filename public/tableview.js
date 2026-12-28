// 比較テーブルの画面。データの正本はノード(行=親の直下の子ノード、セル=行ノードの本文の「列ID:: 値」)で、
// この画面は毎回そこから描画する(表のための別データは持たない)。編集は src/table-ops.js のコマンド経由で、Undo/Redo は地図と共通。
import { TYPE_LABEL, COL_TYPES, readTable, normalizeValue, compareValues, matchCond, FILTER_OPS, toCsv, parseCsv, isUrl } from '/src/table.js';
import { allProps } from '/src/props.js';
import * as T from '/src/table-ops.js';
import { evalNodeText } from '/src/calc.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const linkify = (html) => html.replace(/\[\[([^\]]+)\]\]/g, '<span class="wl">[[$1]]</span>');
const TITLE = '__title';

export function createTableView(host, ctx) {
  host.innerHTML = '<div class="tb-bar"></div><div class="tb-pop"></div><div class="tb-wrap" tabindex="0"></div><div class="tb-msg"></div><input type="file" class="tb-file" accept=".csv,.tsv,.txt" hidden>';
  const bar = host.querySelector('.tb-bar'), pop = host.querySelector('.tb-pop'), wrap = host.querySelector('.tb-wrap');
  const msgEl = host.querySelector('.tb-msg'), fileEl = host.querySelector('.tb-file');
  const states = new WeakMap();
  const stOf = (p) => { let s = states.get(p); if (!s) { s = { cur: { r: 0, c: 0 }, checked: new Set(), sort: null, filters: [], pop: null }; states.set(p, s); } return s; };
  let M = null, editing = null, pending = false, afterRefresh = null, lastClick = null, dragRow = null, dragCol = null, menuEl = null, msgTimer = null;

  const say = (t) => { msgEl.textContent = t; clearTimeout(msgTimer); msgTimer = setTimeout(() => { msgEl.textContent = ''; }, 5000); };

  /* ---------- モデル(ノードから毎回作る) ---------- */
  function buildModel() {
    const parent = ctx.node();
    if (!parent) return null;
    const F = ctx.pageOf(parent);
    const def = F && readTable(parent.note);
    if (!def) return null;
    const st = stOf(parent);
    const rowsAll = T.rowsOf(parent);
    const colOf = (id) => (id === TITLE ? { id, type: 'text', name: def.titleName } : def.columns.find((c) => c.id === id));
    const val = (row, id) => (id === TITLE ? row.text : allProps(row.note)[id] ?? '');
    let rows = rowsAll.filter((r) => st.filters.every((f) => { const c = colOf(f.col); return !c || matchCond(c, val(r, f.col), f); }));
    if (st.sort && colOf(st.sort.id)) {
      const c = colOf(st.sort.id), d = st.sort.dir;
      rows = [...rows].sort((a, b) => { const x = val(a, c.id), y = val(b, c.id); return x === '' || y === '' ? (x === y ? 0 : x === '' ? 1 : -1) : compareValues(c, x, y) * d; });
    }
    return { parent, F, ed: F.ed, def, st, rowsAll, rows, cols: def.columns.filter((c) => !c.hidden), colOf, val, free: !st.sort && !st.filters.length };
  }

  /* ---------- 描画 ---------- */
  function cellHtml(col, v) {
    if (col.type === 'boolean') return `<input type="checkbox" data-bool ${v === 'true' ? 'checked' : ''}>`;
    if (v === '') return '';
    if (col.type === 'url' && isUrl(v)) return `<a href="${esc(v)}" target="_blank" rel="noopener">${esc(v)}</a>`;
    if (col.type === 'select') return `<span class="pill">${esc(v)}</span>`;
    return linkify(esc(v));
  }
  function barHtml(m) {
    const b = (a, label, extra = '') => `<button data-a="${a}" ${extra}>${label}</button>`;
    const nf = m.st.filters.length;
    return `<b class="tb-title" title="表の親ノード">${esc(m.parent.text || '(無題)')}</b>
      ${b('addRow', '＋行')}${b('addCol', '＋列')}${b('dup', '行を複製')}${b('del', '行を削除')}${b('up', '↑', 'title="行を上へ (Alt+↑)"')}${b('down', '↓', 'title="行を下へ (Alt+↓)"')}
      <span class="sep"></span>${b('pop:filter', `絞り込み${nf ? `(${nf})` : ''}`)}${b('pop:cols', '表示列・設定')}
      ${b('applyOrder', 'この並びをマップに反映', m.st.sort && !m.st.filters.length ? '' : 'disabled title="列の見出しで並べ替えると使えます"')}
      <span class="sep"></span>${b('csvOut', 'CSV出力')}${b('csvIn', 'CSV取込')}${b('drop', '表を解除')}`;
  }
  function popHtml(m) {
    const st = m.st;
    if (st.pop === 'filter') {
      const colsOpt = [{ id: TITLE, name: m.def.titleName }, ...m.def.columns].map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('');
      const ops = Object.entries(FILTER_OPS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('');
      const chips = st.filters.map((f, i) => `<span class="chip">${esc(m.colOf(f.col)?.name ?? f.col)} ${FILTER_OPS[f.op]} ${['empty', 'notempty'].includes(f.op) ? '' : esc(f.value)}<b data-a="fdel:${i}">×</b></span>`).join('');
      return `<select id="fcol">${colsOpt}</select><select id="fop">${ops}</select><input id="fval" placeholder="値"><button data-a="fadd">追加</button><button data-a="fclear">すべて解除</button>${chips}<button data-a="pop:" class="x">閉じる</button>`;
    }
    if (st.pop === 'cols') {
      const rowsH = m.def.columns.map((c) => `<tr><td>${esc(c.name)} <small>${TYPE_LABEL[c.type]}</small></td><td><input type="checkbox" data-ch="vis:${esc(c.id)}" ${c.hidden ? '' : 'checked'}></td><td><input type="checkbox" data-ch="map:${esc(c.id)}" ${m.def.show.includes(c.id) ? 'checked' : ''}></td></tr>`).join('');
      return `<table class="tb-cols"><tr><th>列</th><th>表に表示</th><th>地図に表示</th></tr>${rowsH}</table>
        <label>行名の列の名前 <input data-ch="titleName" value="${esc(m.def.titleName)}" size="10"></label>
        <label>地図に表示する属性の最大数 <input data-ch="maxAttrs" type="number" min="0" max="20" value="${m.def.maxAttrs ?? 3}" style="width:4em"></label><button data-a="pop:" class="x">閉じる</button>`;
    }
    return '';
  }
  function tableHtml(m) {
    const { cols, st, def } = m;
    const sortMark = (id) => (st.sort?.id === id ? (st.sort.dir > 0 ? ' ▲' : ' ▼') : '');
    const w = (c) => `<col style="width:${c.width ?? 140}px">`;
    const total = 70 + (def.titleWidth ?? 180) + cols.reduce((s, c) => s + (c.width ?? 140), 0) + 44;
    const head = `<th class="rh"><input type="checkbox" data-a="checkAll" title="すべて選択"></th>
      <th data-c="0" data-col="${TITLE}" class="th">${esc(def.titleName)}${sortMark(TITLE)}<span class="mn" data-menu>▾</span><span class="rz" data-rz="${TITLE}"></span></th>
      ${cols.map((c, i) => `<th data-c="${i + 1}" data-col="${esc(c.id)}" class="th" draggable="true" title="${TYPE_LABEL[c.type]}(ドラッグで列の並べ替え)">${esc(c.name)} <small>${TYPE_LABEL[c.type]}</small>${sortMark(c.id)}<span class="mn" data-menu>▾</span><span class="rz" data-rz="${esc(c.id)}"></span></th>`).join('')}
      <th class="addc"><button data-a="addCol" title="列を追加">＋</button></th>`;
    const body = m.rows.map((r, ri) => {
      const props = allProps(r.note), kids = r.children.filter((k) => !k.targets).length;
      const cells = cols.map((c, ci) => {
        const v = props[c.id] ?? '';
        const bad = v !== '' && !normalizeValue(c, v).ok;
        return `<td class="cell t-${c.type}${bad ? ' bad' : ''}${st.cur.r === ri && st.cur.c === ci + 1 ? ' cur' : ''}" data-r="${ri}" data-c="${ci + 1}" ${bad ? `title="${esc(normalizeValue(c, v).error)}"` : ''}>${cellHtml(c, v)}</td>`;
      }).join('');
      return `<tr data-r="${ri}" class="${st.cur.r === ri ? 'currow' : ''}${st.checked.has(r) ? ' chk' : ''}">
        <th class="rh"><input type="checkbox" data-chk ${st.checked.has(r) ? 'checked' : ''}><span class="dh" ${m.free ? 'draggable="true" title="ドラッグで行を並べ替え"' : 'title="並べ替え・絞り込み中は行をドラッグできません"'}>⠿</span><i>${ri + 1}</i><span class="gm" data-map title="地図で表示">⤴</span></th>
        <td class="cell title${st.cur.r === ri && st.cur.c === 0 ? ' cur' : ''}" data-r="${ri}" data-c="0">${linkify(esc(r.text))}${kids ? `<small class="kids" title="子ノード(詳細)">${kids}</small>` : ''}</td>${cells}<td class="fill"></td></tr>`;
    }).join('');
    const empty = m.rows.length ? '' : `<tr><td colspan="${cols.length + 4}" class="tb-none">${m.rowsAll.length ? '条件に一致する行がありません' : '行がありません。「＋行」または Tab で追加できます(行=親ノードの子ノード)'}</td></tr>`;
    return `<table class="tb" style="min-width:${total}px"><colgroup><col style="width:70px"><col style="width:${def.titleWidth ?? 180}px">${cols.map(w).join('')}<col style="width:44px"></colgroup><thead><tr>${head}</tr></thead><tbody>${body}${empty}</tbody></table>`;
  }
  function refresh() {
    if (editing) { pending = true; return; }
    pending = false;
    closeMenu();
    const m = (M = buildModel());
    const keepL = wrap.scrollLeft, keepT = wrap.scrollTop;
    if (!m) {
      const node = ctx.node(), def = node && readTable(node.note);
      bar.innerHTML = ''; pop.innerHTML = '';
      wrap.innerHTML = def?.error ? `<div class="tb-empty">⚠ ${esc(def.error)}<br>親ノードの本文の <code>mmtable</code> ブロックを確認してください(内容は変更していません)。</div>`
        : '<div class="tb-empty">比較テーブルがありません。<br>親ノード(または比較したい兄弟ノード)を選択して、上部の「表にする」を押してください。</div>';
      return;
    }
    const sel = ctx.sel();
    for (let n = sel; n; n = ctx.parentOf(n)) if (m.rows.includes(n)) { m.st.cur.r = m.rows.indexOf(n); break; } // 地図で選んだ行を表でも選ぶ
    m.st.cur.r = clamp(m.st.cur.r, 0, Math.max(0, m.rows.length - 1));
    m.st.cur.c = clamp(m.st.cur.c, 0, m.cols.length);
    bar.innerHTML = barHtml(m);
    pop.innerHTML = popHtml(m);
    pop.style.display = m.st.pop ? 'flex' : 'none';
    wrap.innerHTML = tableHtml(m);
    wrap.scrollLeft = keepL; wrap.scrollTop = keepT;
    if (afterRefresh) { const f = afterRefresh; afterRefresh = null; f(); }
  }
  const changed = () => ctx.changed(M.F); // 保存して、地図と表を描き直す
  const targets = (m) => (m.st.checked.size ? m.rows.filter((r) => m.st.checked.has(r)) : m.rows[m.st.cur.r] ? [m.rows[m.st.cur.r]] : []);
  function paintCursor() {
    const m = M;
    wrap.querySelectorAll('.cur,.currow').forEach((e) => e.classList.remove('cur', 'currow'));
    const td = wrap.querySelector(`td.cell[data-r="${m.st.cur.r}"][data-c="${m.st.cur.c}"]`);
    td?.classList.add('cur');
    wrap.querySelector(`tr[data-r="${m.st.cur.r}"]`)?.classList.add('currow');
    td?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  function go(dr, dc) {
    const m = M, { cur } = m.st;
    const r = clamp(cur.r + dr, 0, m.rows.length - 1), c = clamp(cur.c + dc, 0, m.cols.length);
    const rowChanged = r !== cur.r;
    cur.r = r; cur.c = c;
    if (rowChanged && m.rows[r]) ctx.selectNode(m.rows[r]); else paintCursor();
  }

  /* ---------- セルの編集 ---------- */
  function startEdit(r, c, initial = null) {
    const m = M, row = m.rows[r];
    const td = wrap.querySelector(`td.cell[data-r="${r}"][data-c="${c}"]`);
    if (!row || !td) return;
    const col = c === 0 ? null : m.cols[c - 1];
    if (col?.type === 'boolean') { toggleBool(r, c); return; }
    const cur = c === 0 ? row.text : m.val(row, col.id);
    let el;
    if (col?.type === 'select') {
      el = document.createElement('select');
      el.innerHTML = `<option value=""></option>${(col.options ?? []).map((o) => `<option>${esc(o)}</option>`).join('')}${cur && !(col.options ?? []).includes(cur) ? `<option>${esc(cur)}</option>` : ''}`;
    } else if (!col || col.type === 'number' || col.type === 'url' || col.type === 'date') { // 日付は 2026-12-31 / 2026/12/31 / 2026年12月31日 などの文字入力を受け付ける
      el = document.createElement('input');
      el.type = 'text';
      if (col?.type === 'date') el.placeholder = '2026-12-31';
    }
    else { el = document.createElement('textarea'); el.rows = Math.min(6, Math.max(2, cur.split('\n').length)); }
    el.className = 'tb-edit';
    td.innerHTML = '';
    td.append(el);
    el.value = initial ?? cur;
    el.focus();
    if (initial === null && el.select) el.select(); else if (el.setSelectionRange && initial !== null) el.setSelectionRange(el.value.length, el.value.length);
    editing = { r, c, el, col, row };
    m.st.cur = { r, c };
    el.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      e.stopPropagation();
      const multi = el.tagName === 'TEXTAREA';
      if (e.key === 'Enter' && !(multi && e.shiftKey)) { e.preventDefault(); commitEdit('down'); }
      else if (e.key === 'Tab') { e.preventDefault(); commitEdit(e.shiftKey ? 'left' : 'right'); }
      else if (e.key === 'Escape') { e.preventDefault(); cancelEdit(); }
    });
    el.addEventListener('blur', () => { if (editing?.el === el) commitEdit(null, true); });
  }
  function endEditing() { editing = null; }
  function cancelEdit() { endEditing(); refresh(); wrap.focus(); }
  function commitEdit(move, fromBlur = false) {
    const e = editing, m = M;
    if (!e) return;
    let text = e.el.value;
    let ok = true;
    if (e.c === 0) {
      const t = (evalNodeText(text)?.text ?? text).replace(/\s*\n\s*/g, ' ').trim();
      if (t && t !== e.row.text) m.ed.setText(e.row, t);
    } else {
      const calc = evalNodeText(text);
      if (calc?.text) text = e.col.type === 'number' ? String(Number(calc.value.toPrecision(12))) : calc.text; // 「1200*3=」→ 数値列は結果の数値、テキスト列は「式=結果」
      const n = normalizeValue(e.col, text);
      if (!n.ok) { say(`${e.col.name}: ${n.error}`); ok = false; } else T.setCell(m.ed, e.row, e.col.id, n.value);
    }
    if (!ok && !fromBlur) { e.el.focus(); return; }   // Enter/Tab で不正な値 → 編集を続ける
    endEditing();
    if (move) { // 確定後のカーソル移動
      const { cur } = m.st;
      if (move === 'down') cur.r = Math.min(cur.r + 1, m.rows.length - 1);
      else if (move === 'right') { if (cur.c < m.cols.length) cur.c++; else if (cur.r < m.rows.length - 1) { cur.r++; cur.c = 0; } else if (m.free) { addRowAfter(true); return; } }
      else if (move === 'left') { if (cur.c > 0) cur.c--; else if (cur.r > 0) { cur.r--; cur.c = m.cols.length; } }
    }
    changed();
    wrap.focus();
  }
  function toggleBool(r, c) {
    const m = M, row = m.rows[r], col = m.cols[c - 1];
    T.setCell(m.ed, row, col.id, m.val(row, col.id) === 'true' ? '' : 'true');
    m.st.cur = { r, c };
    changed();
  }

  /* ---------- 行・列の操作 ---------- */
  function addRowAfter(editTitle = false) {
    const m = M;
    m.st.filters = [];
    const rows = T.rowsOf(m.parent);
    const after = m.free && m.rows[m.st.cur.r] ? m.rows[m.st.cur.r] : rows.at(-1) ?? null;
    const node = T.addRow(m.ed, m.parent, after);
    m.st.cur = { r: rows.indexOf(after) + 1, c: 0 };
    if (!after) m.st.cur.r = 0;
    afterRefresh = () => startEdit(M.rows.indexOf(node), 0);
    changed();
    return node;
  }
  function moveBy(dir) {
    const m = M;
    if (!m.free) { say('並べ替え・絞り込み中は行を移動できません'); return; }
    const sel = targets(m);
    if (!sel.length) return;
    const idx = sel.map((r) => m.rowsAll.indexOf(r));
    const before = dir < 0 ? m.rowsAll[Math.min(...idx) - 1] : m.rowsAll[Math.max(...idx) + 2] ?? null;
    if (dir < 0 && !before) return;
    if (dir > 0 && Math.max(...idx) >= m.rowsAll.length - 1) return;
    T.moveRows(m.ed, m.parent, sel, before ?? null);
    m.st.cur.r = clamp(m.st.cur.r + dir, 0, m.rows.length - 1);
    changed();
  }
  function colMenu(x, y, id) {
    const m = M, isTitle = id === TITLE, col = m.colOf(id);
    const items = [['名前を変更…', () => {
      const n = prompt('列の名前', col.name);
      if (n === null || !n.trim()) return;
      if (isTitle) T.setTableOption(m.ed, m.parent, { titleName: n.trim() }); else T.updateColumn(m.ed, m.parent, id, { name: n.trim() });
      changed();
    }]];
    const sortItem = (label, dir) => [label, () => { m.st.sort = dir ? { id, dir } : null; refresh(); }, { checked: m.st.sort?.id === id && m.st.sort.dir === dir }];
    if (!isTitle) {
      for (const t of COL_TYPES) items.push([`型: ${TYPE_LABEL[t]}`, () => {
        let options = col.options;
        if (t === 'select' && !options?.length) { const o = prompt('選択肢をカンマ区切りで入力(例: SUS304,SUS316)', ''); options = (o ?? '').split(/[,、]/).map((s) => s.trim()).filter(Boolean); }
        T.updateColumn(m.ed, m.parent, id, { type: t, options: t === 'select' ? options : undefined });
        changed();
      }, { checked: col.type === t }]);
      if (col.type === 'select') items.push(['選択肢を編集…', () => {
        const o = prompt('選択肢をカンマ区切りで入力', (col.options ?? []).join(','));
        if (o === null) return;
        T.updateColumn(m.ed, m.parent, id, { options: o.split(/[,、]/).map((s) => s.trim()).filter(Boolean) });
        changed();
      }]);
      items.push(['地図のノードに表示', () => { T.setShow(m.ed, m.parent, id, !m.def.show.includes(id)); changed(); }, { checked: m.def.show.includes(id) }]);
      items.push(['この列を隠す', () => { T.updateColumn(m.ed, m.parent, id, { hidden: true }); changed(); }]);
      const i = m.def.columns.findIndex((c) => c.id === id);
      items.push(['← 左へ移動', () => { T.moveColumn(m.ed, m.parent, id, i - 1); changed(); }, { disabled: i === 0 }]);
      items.push(['右へ移動 →', () => { T.moveColumn(m.ed, m.parent, id, i + 1); changed(); }, { disabled: i === m.def.columns.length - 1 }]);
      items.push(['列をコピー', () => copyText(m.rows.map((r) => m.val(r, id).replace(/\n/g, ' ')).join('\n'), '列をコピーしました(貼り付け先の先頭セルで Ctrl+V)')]);
    }
    items.push(sortItem('昇順で並べ替え', 1), sortItem('降順で並べ替え', -1), sortItem('並べ替えを解除', 0));
    if (!isTitle) items.push(['列を削除…', () => {
      const n = T.countValues(m.parent, id);
      if (!ctx.confirm(`列「${col.name}」を削除します。${n ? `${n}行に入力済みの値も削除されます。` : ''}(Ctrl+Z で元に戻せます)`)) return;
      T.deleteColumn(m.ed, m.parent, id);
      changed();
    }]);
    showMenu(x, y, items);
  }
  function showMenu(x, y, items) {
    closeMenu();
    menuEl = document.createElement('div');
    menuEl.className = 'tb-menu';
    menuEl.innerHTML = items.map(([l, , o], i) => `<div class="mi${o?.disabled ? ' dis' : ''}" data-i="${i}">${o?.checked ? '✓ ' : '　'}${esc(l)}</div>`).join('');
    menuEl.style.left = `${Math.min(x, innerWidth - 220)}px`; menuEl.style.top = `${Math.min(y, innerHeight - items.length * 26 - 10)}px`;
    menuEl.addEventListener('click', (e) => { const d = e.target.closest('.mi'); if (!d || d.classList.contains('dis')) return; const f = items[Number(d.dataset.i)][1]; closeMenu(); f(); });
    document.body.append(menuEl);
  }
  function closeMenu() { menuEl?.remove(); menuEl = null; }
  document.addEventListener('mousedown', (e) => { if (menuEl && !menuEl.contains(e.target)) closeMenu(); });

  /* ---------- クリップボード・CSV ---------- */
  async function copyText(text, note) {
    try { await navigator.clipboard.writeText(text); say(note); } catch { say('クリップボードへコピーできませんでした'); }
  }
  const tsvCell = (s) => (/[\t\n"]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  function copySelection() {
    const m = M, sel = m.st.checked.size ? targets(m) : null;
    if (sel) {
      const head = [m.def.titleName, ...m.cols.map((c) => c.name)];
      copyText([head, ...sel.map((r) => [r.text, ...m.cols.map((c) => m.val(r, c.id))])].map((r) => r.map(tsvCell).join('\t')).join('\n'), `${sel.length}行をコピーしました(見出し付き・タブ区切り)`);
    } else {
      const row = m.rows[m.st.cur.r];
      if (row) copyText(m.st.cur.c === 0 ? row.text : m.val(row, m.cols[m.st.cur.c - 1].id), 'セルをコピーしました');
    }
  }
  function pasteMatrix(matrix) { // 現在のセルを左上として貼り付ける。行が足りなければ追加する
    const m = M, { cur } = m.st;
    let bad = 0, made = 0;
    m.ed.batch(() => {
      matrix.forEach((vals, i) => {
        let row = m.rows[cur.r + i];
        if (!row) { row = T.addRow(m.ed, m.parent, T.rowsOf(m.parent).at(-1) ?? null); made++; }
        vals.forEach((v, j) => {
          const c = cur.c + j;
          if (c === 0) { const t = v.replace(/\s*\n\s*/g, ' ').trim(); if (t) m.ed.setText(row, t); return; }
          const col = m.cols[c - 1];
          if (!col) return;
          const n = normalizeValue(col, v);
          if (n.ok) T.setCell(m.ed, row, col.id, n.value); else bad++;
        });
      });
    });
    say(`貼り付けました${made ? `(${made}行を追加)` : ''}${bad ? `。型に合わない値 ${bad} 件は貼り付けませんでした` : ''}`);
    changed();
  }
  const parseTsv = (t) => (/[\t\n]/.test(t.replace(/\r?\n$/, '')) ? parseCsv(t.replace(/\r?\n$/, ''), '\t') : [[t]]);
  async function csvOut() {
    const m = M;
    const matrix = [[m.def.titleName, ...m.cols.map((c) => c.name)], ...m.rows.map((r) => [r.text, ...m.cols.map((c) => m.val(r, c.id))])];
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['\uFEFF', toCsv(matrix)], { type: 'text/csv;charset=utf-8' })); // BOM付きUTF-8(Excelで文字化けしない)
    a.download = `${(m.parent.text || '表').replace(/[\\/:*?"<>|]/g, '_')}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    say(`CSVを出力しました(${m.rows.length}行${m.free ? '' : '・現在の並び/絞り込みのまま'})`);
  }
  fileEl.addEventListener('change', async () => {
    const f = fileEl.files[0];
    fileEl.value = '';
    if (!f || !M) return;
    const buf = await f.arrayBuffer();
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { text = new TextDecoder('shift_jis').decode(buf); } // Excelの既定(Shift_JIS)にも対応
    const matrix = parseCsv(text);
    if (matrix.length < 2) { say('取り込める行がありません(1行目は見出し、先頭列は行名)'); return; }
    if (!ctx.confirm(`${matrix.length - 1}行を取り込みます(1行目=列名、先頭列=行名)。既存の行の後ろに追加し、列名が一致しない列は新しく作ります。`)) return;
    const r = T.importMatrix(M.ed, M.parent, matrix);
    say(`${r.rows}行を取り込みました(新しい列 ${r.columns})`);
    changed();
  });

  /* ---------- イベント ---------- */
  host.addEventListener('click', (e) => {
    const a = e.target.closest('[data-a]');
    if (a && M) { action(a.dataset.a, e); return; }
    const m = M;
    if (!m) return;
    const menu = e.target.closest('[data-menu]');
    if (menu) { const r = menu.getBoundingClientRect(); colMenu(r.left, r.bottom + 2, menu.closest('th').dataset.col); return; }
    const th = e.target.closest('th.th');
    if (th && !e.target.closest('.rz')) { // 見出しのクリックで 昇順 → 降順 → 解除
      const id = th.dataset.col, s = m.st.sort;
      m.st.sort = !s || s.id !== id ? { id, dir: 1 } : s.dir === 1 ? { id, dir: -1 } : null;
      refresh();
      return;
    }
    if (e.target.closest('[data-map]')) { const tr = e.target.closest('tr'); ctx.showInMap(m.rows[Number(tr.dataset.r)]); return; }
    if (e.target.matches('[data-chk]')) { const row = m.rows[Number(e.target.closest('tr').dataset.r)]; if (e.target.checked) m.st.checked.add(row); else m.st.checked.delete(row); refresh(); return; }
    const td = e.target.closest('td.cell');
    if (!td || editing) return;
    const r = Number(td.dataset.r), c = Number(td.dataset.c);
    if (e.target.matches('[data-bool]')) { toggleBool(r, c); return; }
    if (e.target.closest('a[href]')) return;
    if ((e.ctrlKey || e.metaKey) && ctx.openLinkText(c === 0 ? m.rows[r].text : m.val(m.rows[r], m.cols[c - 1].id), m.rows[r])) return; // Ctrl+クリック: セル内のリンクを開く
    const dbl = lastClick && lastClick.r === r && lastClick.c === c && Date.now() - lastClick.t < 450;
    lastClick = { r, c, t: Date.now() };
    const rowChanged = m.st.cur.r !== r;
    m.st.cur = { r, c };
    if (dbl) { startEdit(r, c); return; }
    if (rowChanged) ctx.selectNode(m.rows[r]); else paintCursor();
    wrap.focus();
  });
  host.addEventListener('change', (e) => {
    const m = M, ch = e.target.dataset?.ch;
    if (!m || !ch) return;
    const [k, id] = ch.split(':');
    if (k === 'vis') T.updateColumn(m.ed, m.parent, id, { hidden: !e.target.checked });
    else if (k === 'map') T.setShow(m.ed, m.parent, id, e.target.checked);
    else if (k === 'titleName') { if (!e.target.value.trim()) return; T.setTableOption(m.ed, m.parent, { titleName: e.target.value.trim() }); }
    else if (k === 'maxAttrs') T.setTableOption(m.ed, m.parent, { maxAttrs: clamp(Math.round(Number(e.target.value) || 0), 0, 20) });
    changed();
  });
  function action(a) {
    const m = M, [k, arg] = a.split(':');
    switch (k) {
      case 'addRow': addRowAfter(true); break;
      case 'addCol': {
        const name = prompt('列の名前', '新しい列');
        if (name === null) break;
        const id = T.addColumn(m.ed, m.parent, { name: name.trim() || '新しい列' });
        m.st.cur = { r: m.st.cur.r, c: m.cols.length + 1 };
        say(`列「${name.trim() || '新しい列'}」を追加しました(見出しの▾で型などを変更)`);
        void id;
        changed();
        break;
      }
      case 'dup': { const t = targets(m); if (t.length) { T.duplicateRows(m.ed, t); m.st.checked.clear(); changed(); } break; }
      case 'del': {
        const t = targets(m);
        if (!t.length) break;
        if (t.length > 1 && !ctx.confirm(`${t.length}行を削除します(各行の子ノードも削除されます。Ctrl+Z で元に戻せます)`)) break;
        const next = T.deleteRows(m.ed, t);
        m.st.checked.clear();
        changed();
        void next;
        break;
      }
      case 'up': moveBy(-1); break;
      case 'down': moveBy(1); break;
      case 'checkAll': if (m.st.checked.size === m.rows.length) m.st.checked.clear(); else m.rows.forEach((r) => m.st.checked.add(r)); refresh(); break;
      case 'pop': m.st.pop = arg && m.st.pop !== arg ? arg : null; refresh(); break;
      case 'fadd': {
        const col = pop.querySelector('#fcol').value, op = pop.querySelector('#fop').value, value = pop.querySelector('#fval').value;
        if (!['empty', 'notempty'].includes(op) && value === '') { say('絞り込みの値を入力してください'); break; }
        m.st.filters.push({ col, op, value });
        refresh();
        break;
      }
      case 'fdel': m.st.filters.splice(Number(arg), 1); refresh(); break;
      case 'fclear': m.st.filters = []; refresh(); break;
      case 'applyOrder': T.applyOrder(m.ed, m.parent, m.rows); m.st.sort = null; say('並べ替えた順序をマップ(兄弟ノードの順序)に反映しました'); changed(); break;
      case 'csvOut': csvOut(); break;
      case 'csvIn': fileEl.click(); break;
      case 'drop':
        if (!ctx.confirm('この親ノードの比較テーブル(列の定義)を解除します。各行の属性値(本文の「列ID:: 値」)と行ノードは残ります。')) break;
        T.removeTableDef(m.ed, m.parent);
        changed();
        break;
      default:
    }
  }

  // 列幅のドラッグ変更
  wrap.addEventListener('pointerdown', (e) => {
    const rz = e.target.closest('.rz');
    if (!rz || !M) return;
    e.preventDefault();
    const m = M, id = rz.dataset.rz, th = rz.closest('th'), colEls = wrap.querySelectorAll('colgroup col');
    const idx = [...th.parentElement.children].indexOf(th), x0 = e.clientX, w0 = th.getBoundingClientRect().width;
    let w = w0;
    rz.setPointerCapture(e.pointerId);
    const mv = (ev) => { w = clamp(Math.round(w0 + ev.clientX - x0), 60, 800); colEls[idx].style.width = `${w}px`; };
    const up = () => {
      rz.removeEventListener('pointermove', mv); rz.removeEventListener('pointerup', up);
      if (w === Math.round(w0)) return;
      if (id === TITLE) T.setTableOption(m.ed, m.parent, { titleWidth: w }); else T.updateColumn(m.ed, m.parent, id, { width: w });
      changed();
    };
    rz.addEventListener('pointermove', mv); rz.addEventListener('pointerup', up);
  });
  // 列・行のドラッグ&ドロップによる並べ替え
  wrap.addEventListener('dragstart', (e) => {
    const th = e.target.closest?.('th[draggable][data-col]'), dh = e.target.closest?.('.dh[draggable]');
    if (th) { dragCol = th.dataset.col; e.dataTransfer.setData('text/plain', dragCol); e.dataTransfer.effectAllowed = 'move'; }
    else if (dh) { dragRow = M.rows[Number(dh.closest('tr').dataset.r)]; e.dataTransfer.setData('text/plain', dragRow.text); e.dataTransfer.effectAllowed = 'move'; }
  });
  const clearDrop = () => wrap.querySelectorAll('.dropL,.dropR,.dropT,.dropB').forEach((n) => n.classList.remove('dropL', 'dropR', 'dropT', 'dropB'));
  wrap.addEventListener('dragover', (e) => {
    clearDrop();
    if (dragCol) {
      const th = e.target.closest('th[data-col]');
      if (!th || th.dataset.col === dragCol || th.dataset.col === TITLE) return;
      e.preventDefault();
      th.classList.add(e.offsetX < th.offsetWidth / 2 ? 'dropL' : 'dropR');
    } else if (dragRow) {
      const tr = e.target.closest('tbody tr[data-r]');
      if (!tr) return;
      e.preventDefault();
      tr.classList.add(e.offsetY < tr.offsetHeight / 2 ? 'dropT' : 'dropB');
    }
  });
  wrap.addEventListener('drop', (e) => {
    const m = M;
    if (dragCol) {
      const th = e.target.closest('th[data-col]');
      if (th && th.dataset.col !== dragCol && th.dataset.col !== TITLE) {
        e.preventDefault();
        const ids = m.def.columns.map((c) => c.id);
        let to = ids.indexOf(th.dataset.col) + (e.offsetX < th.offsetWidth / 2 ? 0 : 1);
        if (ids.indexOf(dragCol) < to) to--;
        T.moveColumn(m.ed, m.parent, dragCol, to);
        changed();
      }
    } else if (dragRow) {
      const tr = e.target.closest('tbody tr[data-r]');
      if (tr && m.free) {
        e.preventDefault();
        const target = m.rows[Number(tr.dataset.r)], top = e.offsetY < tr.offsetHeight / 2;
        const before = top ? target : m.rowsAll[m.rowsAll.indexOf(target) + 1] ?? null;
        if (target !== dragRow && before !== dragRow) { T.moveRows(m.ed, m.parent, [dragRow], before); changed(); }
      }
    }
    dragCol = dragRow = null;
    clearDrop();
  });
  wrap.addEventListener('dragend', () => { dragCol = dragRow = null; clearDrop(); });

  // キーボード操作(グリッド)
  wrap.addEventListener('keydown', (e) => {
    const m = M;
    if (!m || editing || e.target !== wrap) return;
    const mod = e.ctrlKey || e.metaKey, { cur } = m.st;
    if (mod) {
      const k = e.key.toLowerCase();
      if (k === 'z' || k === 'y') { e.preventDefault(); ctx.undo(k === 'y' || e.shiftKey); }
      else if (k === 'c') { e.preventDefault(); copySelection(); }
      else if (k === 'a') { e.preventDefault(); m.rows.forEach((r) => m.st.checked.add(r)); refresh(); }
      else if (k === 'enter') { e.preventDefault(); addRowAfter(true); }
      return;
    }
    const arrows = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); moveBy(e.key === 'ArrowUp' ? -1 : 1); return; }
    if (arrows[e.key]) { e.preventDefault(); go(...arrows[e.key]); }
    else if (e.key === 'Tab') {
      e.preventDefault();
      if (e.shiftKey) { if (cur.c > 0) go(0, -1); else if (cur.r > 0) { cur.c = m.cols.length; go(-1, 0); } }
      else if (cur.c < m.cols.length) go(0, 1);
      else if (cur.r < m.rows.length - 1) { cur.c = 0; go(1, 0); }
      else if (m.free) addRowAfter(true); // 最後のセルで Tab → 新しい行
    } else if (e.key === 'Enter' || e.key === 'F2') { e.preventDefault(); startEdit(cur.r, cur.c); }
    else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      const row = m.rows[cur.r], col = m.cols[cur.c - 1];
      if (row && col && T.setCell(m.ed, row, col.id, '')) changed();
    } else if (e.key === 'Escape') { if (m.st.checked.size || m.st.pop) { m.st.checked.clear(); m.st.pop = null; refresh(); } }
    else if (e.key.length === 1 && !e.altKey) { e.preventDefault(); startEdit(cur.r, cur.c, e.key); } // そのまま入力で編集開始
  });
  wrap.addEventListener('paste', (e) => {
    if (!M || editing) return;
    e.preventDefault();
    pasteMatrix(parseTsv(e.clipboardData.getData('text')));
  });

  return {
    refresh,
    isEditing: () => !!editing,
    focus: () => wrap.focus(),
    flushPending: () => { if (pending && !editing) refresh(); },
  };
}
