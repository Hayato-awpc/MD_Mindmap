// Node operations on a parsed document. UI-independent. Every mutation is an undoable command.
// Methods that change structure return the node the UI should select next (or null if refused).
import { History } from './history.js';
import { isSummary } from './markdown.js';

export function makeNode(text = '') {
  return { text, level: 0, raw: null, dirty: true, meta: {}, note: [], children: [] };
}

const subtree = (n, out = []) => {
  out.push(n);
  n.children.forEach((c) => subtree(c, out));
  return out;
};

export class Editor {
  constructor(doc, history = new History()) {
    this.doc = doc;
    this.history = history;
  }

  /** @returns {{parent:object|null, list:object[], index:number}|null} */
  find(node, parent = null, list = this.doc.roots) {
    const i = list.indexOf(node);
    if (i >= 0) return { parent, list, index: i };
    for (const c of list) {
      const r = this.find(node, c, c.children);
      if (r) return r;
    }
    return null;
  }

  #run(cmd) {
    cmd.owner = this;
    cmd.do();
    this.history.push(cmd);
  }

  // Inserting under a folded parent unfolds it so the new node is visible.
  #insertCmd(parent, index, node) {
    const list = parent.children;
    const wasFold = parent.meta.fold;
    const wasDirty = parent.dirty;
    return {
      do() {
        if (wasFold) { delete parent.meta.fold; parent.dirty = true; }
        list.splice(index, 0, node);
      },
      undo() {
        list.splice(list.indexOf(node), 1);
        if (wasFold) { parent.meta.fold = wasFold; parent.dirty = wasDirty; }
      },
    };
  }

  /** Tab: add a child (appended last) and return it. */
  addChild(parent, text = '') {
    const node = makeNode(text);
    this.#run(this.#insertCmd(parent, parent.children.length, node));
    return node;
  }

  /** Enter: add a sibling right after `node`. The root has no sibling (returns null). */
  addSibling(node, text = '') {
    const f = this.find(node);
    if (!f || !f.parent) return null;
    const n = makeNode(text);
    this.#run(this.#insertCmd(f.parent, f.index + 1, n));
    return n;
  }

  #order() {
    const m = new Map();
    let i = 0;
    const w = (ns) => ns.forEach((n) => { m.set(n, i++); w(n.children); });
    w(this.doc.roots);
    return m;
  }

  /**
   * 選択ノード群から、ルートと「選択済みノードの子孫」を除いた最上位ノードを文書順で返す。
   * withFloating=true のときは、フローティングトピック(2つ目以降のH1)も対象に含める(削除用)。
   */
  topLevel(nodes, withFloating = false) {
    const set = new Set(nodes);
    const order = this.#order();
    const ok = (n) => { const f = this.find(n); return !!f && (!!f.parent || (withFloating && f.index > 0)); };
    return [...set]
      .filter((n) => {
        if (!ok(n)) return false;
        // ルート(操作対象外)が選択に含まれていても、その子孫を除外しない
        for (let p = this.find(n).parent; p; p = this.find(p)?.parent) if (set.has(p) && ok(p)) return false;
        return true;
      })
      .sort((a, b) => order.get(a) - order.get(b));
  }

  // 対象が全ていなくなった要約ノード(list内)を返す
  #orphans(list, gone) {
    return list.filter((s) => isSummary(s) && !gone.has(s) && s.targets.every((t) => gone.has(t) || !list.includes(t)));
  }

  /** Delete: 選択ノードを子孫ごと削除(ルートは不可)。対象を失った要約ノードも同時に消す。選択すべきノードを返す。 */
  removeMany(nodes) {
    const tops = this.topLevel(nodes, true);
    if (!tops.length) return null;
    const gone = new Set(tops);
    const order = this.#order();
    const orphans = [];
    for (const l of new Set(tops.map((n) => this.find(n).list))) orphans.push(...this.#orphans(l, gone));
    const entries = [...tops, ...orphans]
      .map((n) => { const f = this.find(n); return { node: n, list: f.list, index: f.index }; })
      .sort((a, b) => order.get(a.node) - order.get(b.node));
    const all = new Set(entries.map((e) => e.node));
    const fl = this.find(tops.at(-1));
    let next = null;
    for (let i = fl.index + 1; i < fl.list.length && !next; i++) if (!all.has(fl.list[i])) next = fl.list[i];
    for (let i = fl.index - 1; i >= 0 && !next; i--) if (!all.has(fl.list[i])) next = fl.list[i];
    next ??= fl.parent;
    this.#run({
      do: () => [...entries].reverse().forEach((e) => e.list.splice(e.list.indexOf(e.node), 1)),
      undo: () => entries.forEach((e) => e.list.splice(e.index, 0, e.node)),
    });
    return next;
  }

  remove(node) { return this.removeMany([node]); }

  /**
   * 要約ノードを作る。選択ノードは同じ親の子であること。最初〜最後の対象の間(通常の子)を覆い、
   * 最後の対象の直後に挿入する。作成できなければ null。
   */
  #summarySpan(nodes) {
    const tops = this.topLevel(nodes).filter((n) => !isSummary(n));
    if (!tops.length) return null;
    const f0 = this.find(tops[0]);
    if (!tops.every((n) => this.find(n).list === f0.list)) return null;
    const list = f0.list;
    const idx = tops.map((n) => list.indexOf(n));
    const lo = Math.min(...idx), hi = Math.max(...idx);
    return { parent: f0.parent, list, hi, targets: list.slice(lo, hi + 1).filter((n) => !isSummary(n)) };
  }

  /** 選択ノードと全く同じ範囲を覆う既存の要約があれば返す(同じ箇所の要約は1つだけにするため)。 */
  existingSummary(nodes) {
    const sp = this.#summarySpan(nodes);
    if (!sp) return null;
    return sp.list.find((s) => isSummary(s) && s.targets.length === sp.targets.length && s.targets.every((t, i) => t === sp.targets[i])) ?? null;
  }

  createSummary(nodes) {
    const sp = this.#summarySpan(nodes);
    if (!sp || this.existingSummary(nodes)) return null; // 同じ範囲の要約は重ねて作らない
    const s = makeNode('');
    s.targets = sp.targets;
    this.#run(this.#insertCmd(sp.parent, sp.hi + 1, s));
    return s;
  }

  /** 複数ノードをまとめて newParent の index 位置(移動前の並びでの位置)へ移す。順序は文書順を維持。 */
  moveMany(nodes, newParent, index = newParent.children.length) {
    const tops = this.topLevel(nodes).filter((n) => !isSummary(n));
    if (!tops.length || isSummary(newParent)) return null;
    const all = tops.flatMap((n) => subtree(n));
    if (all.includes(newParent)) return null; // 循環
    const to = newParent.children;
    const order = this.#order();
    const ents = tops.map((n) => { const f = this.find(n); return { node: n, list: f.list, index: f.index }; });
    const inTo = ents.filter((e) => e.list === to);
    let idx = index - inTo.filter((e) => e.index < index).length;
    idx = Math.max(0, Math.min(idx, to.length - inTo.length));
    if (inTo.length === ents.length && ents.every((e, i) => e.index === idx + i)) return tops; // 位置不変
    const gone = new Set(tops);
    const orphanEnts = [];
    for (const l of new Set(ents.map((e) => e.list))) {
      if (l === to) continue;
      for (const o of this.#orphans(l, gone)) orphanEnts.push({ node: o, list: l, index: l.indexOf(o) });
    }
    const removal = [...ents, ...orphanEnts].sort((a, b) => order.get(a.node) - order.get(b.node));
    const prevDirty = all.map((n) => n.dirty);
    const wasFold = newParent.meta.fold;
    const pDirty = newParent.dirty;
    this.#run({
      do: () => {
        [...removal].reverse().forEach((e) => e.list.splice(e.list.indexOf(e.node), 1));
        if (wasFold) { delete newParent.meta.fold; newParent.dirty = true; }
        to.splice(idx, 0, ...tops);
        all.forEach((n) => { n.dirty = true; });
      },
      undo: () => {
        tops.forEach((n) => to.splice(to.indexOf(n), 1));
        removal.forEach((e) => e.list.splice(e.index, 0, e.node));
        all.forEach((n, i) => { n.dirty = prevDirty[i]; });
        if (wasFold) { newParent.meta.fold = wasFold; newParent.dirty = pDirty; }
      },
    });
    return tops;
  }

  /**
   * ファイルをまたぐ移動。this=移動元のエディタ、dst=移動先のエディタ。移動元・移動先の両ファイルを
   * 1つのUndoステップで変更する(Undoで両方が元に戻る)。移動したノードの所属は adopt() で更新される。
   */
  moveManyTo(nodes, dst, newParent, index = newParent.children.length) {
    if (dst === this) return this.moveMany(nodes, newParent, index);
    const tops = this.topLevel(nodes).filter((n) => !isSummary(n));
    if (!tops.length || isSummary(newParent) || !dst.find(newParent)) return null;
    const to = newParent.children;
    index = Math.max(0, Math.min(index, to.length));
    const all = tops.flatMap((n) => subtree(n));
    const order = this.#order();
    const ents = tops.map((n) => { const f = this.find(n); return { node: n, list: f.list, index: f.index }; });
    const gone = new Set(tops);
    const orphanEnts = [];
    for (const l of new Set(ents.map((e) => e.list))) {
      for (const o of this.#orphans(l, gone)) orphanEnts.push({ node: o, list: l, index: l.indexOf(o) }); // 対象を失う要約も元ファイルから消す
    }
    const removal = [...ents, ...orphanEnts].sort((a, b) => order.get(a.node) - order.get(b.node));
    const prevDirty = all.map((n) => n.dirty);
    const wasFold = newParent.meta.fold;
    const pDirty = newParent.dirty;
    const src = this;
    this.#run({
      owners: [src, dst],
      do: () => {
        [...removal].reverse().forEach((e) => e.list.splice(e.list.indexOf(e.node), 1));
        if (wasFold) { delete newParent.meta.fold; newParent.dirty = true; }
        to.splice(index, 0, ...tops);
        all.forEach((n) => { n.dirty = true; }); // 階層(#の数)が変わるので見出し行を作り直す
        dst.adopt(all);
      },
      undo: () => {
        tops.forEach((n) => to.splice(to.indexOf(n), 1));
        removal.forEach((e) => e.list.splice(e.index, 0, e.node));
        all.forEach((n, i) => { n.dirty = prevDirty[i]; });
        if (wasFold) { newParent.meta.fold = wasFold; newParent.dirty = pDirty; }
        src.adopt(all);
      },
    });
    return tops;
  }

  /** 移動先側だけの判定(移動元が別ファイルのとき用)。ルールは planDrop と同じ。 */
  planTarget(target, zone) {
    const t = this.find(target);
    if (!t || isSummary(target)) return null;
    if (zone === 'child' || !t.parent) return { parent: target, index: target.children.length, zone: 'child' };
    return { parent: t.parent, index: zone === 'before' ? t.index : t.index + 1, zone };
  }

  /** ノードの所属ファイルが変わったときに呼ばれる(所属の管理は呼び出し側)。 */
  adopt(nodes) { this.onAdopt?.(nodes, this); }

  /** フローティングトピック: ルートとは別の # (H1) 見出し。位置は <!-- mm:pos=x,y --> で保存する。 */
  addFloating(text = '', pos = { x: 0, y: 0 }) {
    const n = makeNode(text);
    n.meta.pos = `${Math.round(pos.x)},${Math.round(pos.y)}`;
    const list = this.doc.roots;
    this.#run({ do: () => list.push(n), undo: () => list.splice(list.indexOf(n), 1) });
    return n;
  }

  setPos(node, pos) {
    const was = node.meta.pos;
    const wasDirty = node.dirty;
    const val = `${Math.round(pos.x)},${Math.round(pos.y)}`;
    if (was === val) return node;
    this.#run({
      do: () => { node.meta.pos = val; node.dirty = true; },
      undo: () => { if (was === undefined) delete node.meta.pos; else node.meta.pos = was; node.dirty = wasDirty; },
    });
    return node;
  }

  /** 複数ノード版のドロップ判定。planDrop と同じ規則。 */
  planDropMany(nodes, target, zone) {
    const tops = this.topLevel(nodes).filter((n) => !isSummary(n));
    if (!tops.length || isSummary(target)) return null;
    if (tops.some((n) => subtree(n).includes(target))) return null;
    const t = this.find(target);
    if (!t) return null;
    if (zone === 'child' || !t.parent) return { parent: target, index: target.children.length, zone: 'child' };
    return { parent: t.parent, index: zone === 'before' ? t.index : t.index + 1, zone };
  }

  /** Move `node` (with subtree) under `newParent` before position `index` (default: last). */
  move(node, newParent, index = newParent.children.length) {
    const from = this.find(node);
    if (!from || !from.parent) return null; // root cannot move
    const nodes = subtree(node);
    if (nodes.includes(newParent)) return null; // would create a cycle
    if (from.list === newParent.children && from.index < index) index--;
    index = Math.max(0, Math.min(index, newParent.children.length - (from.list === newParent.children ? 1 : 0)));
    if (from.list === newParent.children && index === from.index) return node; // 位置が変わらない移動は履歴に積まない
    const to = newParent.children;
    const prevDirty = nodes.map((n) => n.dirty);
    const wasFold = newParent.meta.fold;
    const pDirty = newParent.dirty;
    this.#run({
      do: () => {
        from.list.splice(from.list.indexOf(node), 1);
        if (wasFold) { delete newParent.meta.fold; newParent.dirty = true; }
        to.splice(index, 0, node);
        nodes.forEach((n) => { n.dirty = true; }); // depth may change: regenerate heading lines
      },
      undo: () => {
        to.splice(to.indexOf(node), 1);
        from.list.splice(from.index, 0, node);
        nodes.forEach((n, i) => { n.dirty = prevDirty[i]; });
        if (wasFold) { newParent.meta.fold = wasFold; newParent.dirty = pDirty; }
      },
    });
    return node;
  }

  /**
   * ドロップ位置の判定ルール(対象ノードの高さを上から見た相対位置 relY: 0〜1)
   *   上 25% → 対象の前に兄弟として挿入 / 下 25% → 対象の後ろに兄弟として挿入 / 中央 50% → 対象の子(末尾)にする
   * ルートは兄弟を持てないため、どこに落としても「子にする」になる。
   */
  dropZone(relY) { return relY < 0.25 ? 'before' : relY > 0.75 ? 'after' : 'child'; }

  /** @returns {{parent:object, index:number, zone:'before'|'after'|'child'}|null} 移動できない場合は null */
  planDrop(node, target, zone) {
    const from = this.find(node);
    if (!from || !from.parent) return null; // ルートは移動不可
    if (isSummary(node) || isSummary(target)) return null; // 要約ノードは自動配置のため移動・受け皿にしない
    if (subtree(node).includes(target)) return null; // 自分自身・子孫の上は不可(循環)
    const t = this.find(target);
    if (!t) return null;
    if (zone === 'child' || !t.parent) return { parent: target, index: target.children.length, zone: 'child' };
    return { parent: t.parent, index: zone === 'before' ? t.index : t.index + 1, zone };
  }

  setText(node, text) {
    if (node.text === text) return node;
    const old = node.text;
    const was = node.dirty;
    this.#run({
      do: () => { node.text = text; node.dirty = true; },
      undo: () => { node.text = old; node.dirty = was; },
    });
    return node;
  }

  toggleFold(node) {
    if (!node.children.length) return node;
    const was = node.meta.fold;
    const wasDirty = node.dirty;
    this.#run({
      do: () => { if (was) delete node.meta.fold; else node.meta.fold = true; node.dirty = true; },
      undo: () => { if (was) node.meta.fold = was; else delete node.meta.fold; node.dirty = wasDirty; },
    });
    return node;
  }

  /** ノードの本文(見出しの下の行)を置き換える。属性・列定義・画像の埋め込みなどの編集に使う。 */
  setNote(node, lines) {
    const old = node.note;
    if (old.length === lines.length && old.every((l, i) => l === lines[i])) return node;
    this.#run({ do: () => { node.note = lines; }, undo: () => { node.note = old; } });
    return node;
  }

  /** fn の中で行った操作を、1回のUndoにまとめる(列の削除+各行の属性削除、など)。 */
  batch(fn) {
    const mark = this.history.size;
    const r = fn();
    this.history.mergeSince(mark);
    return r;
  }

  /** 指定位置に新しい子ノードを入れる(index は子リスト内の位置)。 */
  insertChild(parent, index, text = '') {
    const node = makeNode(text);
    this.#run(this.#insertCmd(parent, index, node));
    return node;
  }

  /** ノードを子孫・本文ごと複製して、直後に挿入する。 */
  duplicate(node) {
    const f = this.find(node);
    if (!f || !f.parent) return null;
    const map = new Map();
    const clone = (n) => {
      const meta = { ...n.meta };
      delete meta.pos;
      const c = { text: n.text, level: 0, raw: null, dirty: true, meta, note: [...n.note], children: [] };
      map.set(n, c);
      c.children = n.children.map(clone);
      return c;
    };
    const copy = clone(node);
    for (const [o, c] of map) if (isSummary(o)) c.targets = o.targets.map((t) => map.get(t)).filter(Boolean); // 要約の対象を複製側へ付け替える
    this.#run(this.#insertCmd(f.parent, f.index + 1, copy));
    this.adopt([...map.values()]);
    return copy;
  }

  /** リンク先ページの展開/非展開(<!-- mm:expand --> として保存される)。 */
  toggleExpand(node) {
    const was = node.meta.expand;
    const wasDirty = node.dirty;
    this.#run({
      do: () => { if (was) delete node.meta.expand; else node.meta.expand = true; node.dirty = true; },
      undo: () => { if (was) node.meta.expand = was; else delete node.meta.expand; node.dirty = wasDirty; },
    });
    return node;
  }

  /** Visible nodes in display order (children of folded nodes are skipped). */
  visible(nodes = this.doc.roots, depth = 0, out = []) {
    for (const n of nodes) {
      out.push({ node: n, depth });
      if (!n.meta.fold) this.visible(n.children, depth + 1, out);
    }
    return out;
  }

  /** Arrow keys. left=parent(要約ならその対象), right=first child, up/down=previous/next visible node of the same depth. */
  navigate(node, dir) {
    if (isSummary(node)) {
      return dir === 'left' ? node.targets.find((t) => this.find(t)) ?? this.find(node)?.parent ?? node : node;
    }
    if (dir === 'left') return this.find(node)?.parent ?? node;
    if (dir === 'right') return (!node.meta.fold && node.children.find((c) => !isSummary(c))) || node;
    const vis = this.visible().filter((v) => !isSummary(v.node));
    const i = vis.findIndex((v) => v.node === node);
    if (i < 0) return node;
    const step = dir === 'up' ? -1 : 1;
    for (let j = i + step; j >= 0 && j < vis.length; j += step) {
      if (vis[j].depth === vis[i].depth) return vis[j].node;
    }
    return node;
  }

  undo() { return this.history.undo(); }
  redo() { return this.history.redo(); }
}
