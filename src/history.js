// Undo/Redo stack. A command is { do(), undo() } and must be safely re-runnable (redo calls do()).
/** コマンドが変更したエディタ(=ファイル)の一覧。複数ファイルにまたがる操作の保存対象を知るために使う。 */
export const ownersOf = (cmd) => cmd.owners ?? (cmd.owner ? [cmd.owner] : []);

/** 履歴は複数ファイルのエディタで共有できる(コマンドは対象の文書を自分で保持している)。 */
export class History {
  #undo = [];
  #redo = [];

  push(cmd) {
    this.#undo.push(cmd);
    this.#redo.length = 0;
  }
  undo() {
    const c = this.#undo.pop();
    if (!c) return false;
    c.undo();
    this.#redo.push(c);
    return c;
  }
  redo() {
    const c = this.#redo.pop();
    if (!c) return false;
    c.do();
    this.#undo.push(c);
    return c;
  }
  /** Merge the last n commands into one undo step (e.g. "add node" + "type its text"). */
  merge(n = 2) {
    const cs = this.#undo.splice(-n);
    if (cs.length < 2) { this.#undo.push(...cs); return; }
    this.#undo.push({
      do() { cs.forEach((c) => c.do()); },
      undo() { [...cs].reverse().forEach((c) => c.undo()); },
      owners: cs.flatMap(ownersOf),
    });
  }
  /** 履歴の件数。size を覚えておき、後で mergeSince(mark) で「その後の操作」を1つのUndoにまとめる。 */
  get size() { return this.#undo.length; }
  mergeSince(mark) { const n = this.#undo.length - mark; if (n > 1) this.merge(n); }
  get canUndo() { return this.#undo.length > 0; }
  get canRedo() { return this.#redo.length > 0; }
  clear() { this.#undo.length = 0; this.#redo.length = 0; }
}
