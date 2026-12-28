// Node operations on a parsed document. UI-independent. Every mutation is an undoable command.
// Methods that change structure return the node the UI should select next (or null if refused).
import { History } from './history.js';

export function makeNode(text = '') {
  return { text, level: 0, raw: null, dirty: true, meta: {}, note: [], children: [] };
}

const subtree = (n, out = []) => {
  out.push(n);
  n.children.forEach((c) => subtree(c, out));
  return out;
};

export class Editor {
  constructor(doc) {
    this.doc = doc;
    this.history = new History();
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

  /** Delete: remove the node with its subtree. The root cannot be deleted. Returns node to select. */
  remove(node) {
    const f = this.find(node);
    if (!f || !f.parent) return null;
    const next = f.list[f.index + 1] ?? f.list[f.index - 1] ?? f.parent;
    this.#run({
      do: () => f.list.splice(f.list.indexOf(node), 1),
      undo: () => f.list.splice(f.index, 0, node),
    });
    return next;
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

  /** Visible nodes in display order (children of folded nodes are skipped). */
  visible(nodes = this.doc.roots, depth = 0, out = []) {
    for (const n of nodes) {
      out.push({ node: n, depth });
      if (!n.meta.fold) this.visible(n.children, depth + 1, out);
    }
    return out;
  }

  /** Arrow keys. left=parent, right=first child, up/down=previous/next visible node of the same depth. */
  navigate(node, dir) {
    if (dir === 'left') return this.find(node)?.parent ?? node;
    if (dir === 'right') return node.children.length && !node.meta.fold ? node.children[0] : node;
    const vis = this.visible();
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
