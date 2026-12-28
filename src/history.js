// Undo/Redo stack. A command is { do(), undo() } and must be safely re-runnable (redo calls do()).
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
    return true;
  }
  redo() {
    const c = this.#redo.pop();
    if (!c) return false;
    c.do();
    this.#undo.push(c);
    return true;
  }
  /** Merge the last n commands into one undo step (e.g. "add node" + "type its text"). */
  merge(n = 2) {
    const cs = this.#undo.splice(-n);
    if (cs.length < 2) { this.#undo.push(...cs); return; }
    this.#undo.push({
      do() { cs.forEach((c) => c.do()); },
      undo() { [...cs].reverse().forEach((c) => c.undo()); },
    });
  }
  get canUndo() { return this.#undo.length > 0; }
  get canRedo() { return this.#redo.length > 0; }
  clear() { this.#undo.length = 0; this.#redo.length = 0; }
}
