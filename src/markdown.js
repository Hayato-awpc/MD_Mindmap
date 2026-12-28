// Markdown <-> mindmap tree. No dependencies. Lossless round-trip for unedited nodes.
// Format: frontmatter (type: mindmap) + headings (#..######) as nodes.
// Text under a heading is kept as the node's "note". Unknown frontmatter keys are kept verbatim.

const HEADING = /^(#{1,6})[ \t]+(.*?)[ \t]*$/;
const META = /[ \t]*<!--\s*mm:([^>]*?)\s*-->[ \t]*$/;
const FENCE = /^\s*(```|~~~)/;

/** @typedef {{text:string, level:number, raw:string|null, dirty:boolean, meta:Record<string,string|true>, note:string[], children:Node[]}} Node */

export function parseMeta(s) {
  const meta = {};
  for (const tok of s.trim().split(/\s+/).filter(Boolean)) {
    const i = tok.indexOf('=');
    if (i < 0) meta[tok] = true; else meta[tok.slice(0, i)] = tok.slice(i + 1);
  }
  return meta;
}

export function formatMeta(meta) {
  const parts = Object.entries(meta).map(([k, v]) => (v === true ? k : `${k}=${v}`));
  return parts.length ? ` <!-- mm:${parts.join(' ')} -->` : '';
}

/** Extract [[target|alias#heading]] links from text. */
export function parseLinks(text) {
  const out = [];
  for (const m of text.matchAll(/\[\[([^\]|#]+)(#[^\]|]*)?(?:\|([^\]]*))?\]\]/g)) {
    out.push({ target: m[1].trim(), heading: m[2] ? m[2].slice(1) : null, alias: m[3] ?? null });
  }
  return out;
}

/** @returns {{eol:string, finalNewline:boolean, frontmatter:string[]|null, preamble:string[], roots:Node[]}} */
export function parse(src) {
  const eol = src.includes('\r\n') ? '\r\n' : '\n';
  const finalNewline = /\n$/.test(src);
  let lines = src.split(/\r?\n/);
  if (finalNewline) lines.pop();

  let frontmatter = null;
  let i = 0;
  if (lines[0] === '---') {
    const end = lines.findIndex((l, n) => n > 0 && (l === '---' || l === '...'));
    if (end > 0) { frontmatter = lines.slice(1, end); i = end + 1; }
  }

  const preamble = [];
  const roots = [];
  const stack = []; // open ancestors
  let current = null;
  let inFence = false;

  for (; i < lines.length; i++) {
    const line = lines[i];
    if (FENCE.test(line)) inFence = !inFence;
    const h = !inFence && !FENCE.test(line) ? HEADING.exec(line) : null;
    if (!h) { (current ? current.note : preamble).push(line); continue; }

    let text = h[2];
    let meta = {};
    const mm = META.exec(text);
    if (mm) { meta = parseMeta(mm[1]); text = text.slice(0, mm.index); }
    /** @type {Node} */
    const node = { text, level: h[1].length, raw: line, dirty: false, meta, note: [], children: [] };

    while (stack.length && stack[stack.length - 1].level >= node.level) stack.pop();
    (stack.length ? stack[stack.length - 1].children : roots).push(node);
    stack.push(node);
    current = node;
  }
  return { eol, finalNewline, frontmatter, preamble, roots };
}

function headingLine(node, depth) {
  if (node.raw !== null && !node.dirty) return node.raw;
  return `${'#'.repeat(Math.min(depth + 1, 6))} ${node.text}${formatMeta(node.meta)}`;
}

export function serialize(doc) {
  const out = [];
  if (doc.frontmatter) out.push('---', ...doc.frontmatter, '---');
  out.push(...doc.preamble);
  const walk = (nodes, depth) => {
    for (const n of nodes) {
      out.push(headingLine(n, depth), ...n.note);
      walk(n.children, depth + 1);
    }
  };
  walk(doc.roots, 0);
  return out.join(doc.eol) + (doc.finalNewline ? doc.eol : '');
}

/** Read a scalar frontmatter property (simple "key: value" lines only). */
export function getProp(doc, key) {
  if (!doc.frontmatter) return undefined;
  for (const l of doc.frontmatter) {
    const m = /^([^:#\s][^:]*):[ \t]*(.*?)[ \t]*$/.exec(l);
    if (m && m[1] === key) return m[2].replace(/^["']|["']$/g, '');
  }
  return undefined;
}

export const isMindmap = (doc) => getProp(doc, 'type') === 'mindmap';
