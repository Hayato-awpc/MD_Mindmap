// [[ページ名]] とファイルパスの対応付け(UI非依存)。
import { parseLinks } from './markdown.js';

const stripMd = (s) => s.replace(/\.md$/i, '');
const dirOf = (f) => (f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : '');
export const normTarget = (t) => stripMd(t.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, ''));

/** ノードのテキスト中の最初の [[リンク]]。無ければ null。 */
export const firstLink = (text) => parseLinks(text)[0] ?? null;

/** リンク先が未作成のとき作るファイルのパス(ボールト直下、フォルダ付きならそのフォルダ)。 */
export const pagePathFor = (target) => `${normTarget(target)}.md`;

/**
 * リンク先を既存ファイルに解決する。
 * 1) ボールトからの相対パスが一致  2) パス末尾が一致(ファイル名だけ・部分パスの指定)
 * 複数候補なら 同じフォルダ → パスが短い → 名前順 の順で優先し、ambiguous=true を返す。
 * @param {string} target リンクの [[...]] 内のページ名
 * @param {string[]} files ボールト内の .md の相対パス一覧
 * @param {string} fromPath リンク元ファイルの相対パス
 */
export function resolveLink(target, files, fromPath = '') {
  const t = normTarget(target);
  if (!t) return null;
  const lower = t.toLowerCase();
  const list = files.map((f) => ({ f, base: stripMd(f) }));
  let c = list.filter((x) => x.base === t);
  if (!c.length) c = list.filter((x) => x.base.toLowerCase() === lower);
  if (!c.length) c = list.filter((x) => x.base.endsWith(`/${t}`));
  if (!c.length) c = list.filter((x) => x.base.toLowerCase().endsWith(`/${lower}`));
  if (!c.length) return null;
  const here = dirOf(fromPath);
  c.sort((a, b) => (dirOf(a.f) === here ? 0 : 1) - (dirOf(b.f) === here ? 0 : 1) || a.f.length - b.f.length || a.f.localeCompare(b.f, 'ja'));
  return { path: c[0].f, ambiguous: c.length > 1, candidates: c.map((x) => x.f) };
}

/* ---------------- リネーム・移動に伴うリンクの書き換え ---------------- */
const LINK_RE = /\[\[([^\]|#]+)(#[^\]|]*)?(\|[^\]]*)?\]\]/g;
const baseOf = (p) => p.replace(/\.md$/i, '').split('/').pop();

/** 新しいパスに対するリンクの書き方。元がパス形式ならパス、名前形式で名前が一意なら名前、重複するならパスにする。 */
export function linkTextFor(newPath, newFiles, original) {
  const noExt = newPath.replace(/\.md$/i, '');
  const base = baseOf(newPath).toLowerCase();
  const unique = newFiles.filter((f) => baseOf(f).toLowerCase() === base).length === 1;
  const t = original.includes('/') || !unique ? noExt : baseOf(newPath);
  return /\.md$/i.test(original) ? `${t}.md` : t;
}

/**
 * ファイルのリネーム・移動(mapping: 旧パス→新パス)に合わせて、text 内の [[リンク]] を書き換える。
 * 書き換えるのは「旧ファイル一覧で mapping の対象に解決されるリンク」だけ。別名(|)・見出し(#)は保持する。
 * @param {string} fromPath この text を含むファイルの旧パス(同じフォルダ優先の解決に使う)
 * @returns {{text:string, count:number}}
 */
export function rewriteLinks(text, fromPath, oldFiles, mapping, newFiles) {
  let count = 0;
  const out = text.replace(LINK_RE, (m, target, heading = '', alias = '') => {
    const res = resolveLink(target, oldFiles, fromPath);
    if (!res || !Object.hasOwn(mapping, res.path)) return m;
    const nt = linkTextFor(mapping[res.path], newFiles, target.trim());
    if (nt === target.trim()) return m;
    count++;
    return `[[${nt}${heading}${alias}]]`;
  });
  return { text: out, count };
}
