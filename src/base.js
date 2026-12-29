// Baseマップ: フォルダの階層・ファイル構造をツリーにする(UI非依存)。ファイル一覧から毎回作り直すので、常に最新になる。
const dirOf = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const byJa = (a, b) => a.name.localeCompare(b.name, 'ja', { numeric: true });

/**
 * @param {string} folder 起点のフォルダ(ボールトからの相対パス。ルートは '')
 * @param {{path:string, mtime?:number, birth?:number}[]} files .md ファイル
 * @param {string[]} folders すべてのフォルダ(空フォルダを含む)
 * @returns {{kind:'folder', path:string, name:string, children:Array, fileCount:number, dirCount:number}}
 */
export function buildBase(folder, files, folders) {
  const prefix = folder ? `${folder}/` : '';
  const root = { kind: 'folder', path: folder, name: folder ? folder.split('/').pop() : '(ルート)', children: [] };
  const dirs = new Map([[folder, root]]);
  const ensure = (dir) => {
    if (dirs.has(dir)) return dirs.get(dir);
    if (!dir.startsWith(prefix)) return null;
    const parent = ensure(dirOf(dir));
    if (!parent) return null;
    const node = { kind: 'folder', path: dir, name: dir.split('/').pop(), children: [] };
    parent.children.push(node);
    dirs.set(dir, node);
    return node;
  };
  for (const f of folders) if (f.startsWith(prefix)) ensure(f);
  for (const f of files) {
    if (!f.path.startsWith(prefix)) continue;
    const parent = ensure(dirOf(f.path));
    parent?.children.push({ kind: 'file', path: f.path, name: f.path.split('/').pop().replace(/\.md$/i, ''), mtime: f.mtime, birth: f.birth });
  }
  const finish = (n) => {
    n.fileCount = 0; n.dirCount = 0;
    n.children.sort((a, b) => (a.kind === b.kind ? byJa(a, b) : a.kind === 'folder' ? -1 : 1)); // フォルダが先、次にファイル
    for (const c of n.children) {
      if (c.kind === 'file') n.fileCount++;
      else { finish(c); n.dirCount++; n.fileCount += c.fileCount; n.dirCount += c.dirCount; }
    }
    return n;
  };
  return finish(root);
}

export const countNodes = (t) => 1 + (t.children ?? []).reduce((s, c) => s + countNodes(c), 0);
