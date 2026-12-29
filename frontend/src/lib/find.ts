/**
 * 열어 둔 문서 안에서 글자 찾기.
 *
 * 화면에 그려진 글자를 블록마다 이어 붙여 찾으므로 굵은 글자나 링크로 끊긴 말도 찾는다.
 * 표시는 CSS Custom Highlight로 한다. 본문 DOM을 건드리지 않아 다시 그리기와 부딪히지 않는다.
 */
const SKIP = ".fold-toggle, .code-copy, .katex-mathml, svg, style, script, .edit-host";
const BLOCK = "p, li, td, th, h1, h2, h3, h4, h5, h6, pre, blockquote, figcaption, dt, dd, div, summary";

export function findRanges(container: HTMLElement, query: string): Range[] {
  const q = query.toLowerCase();
  if (!q.trim()) return [];
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode: (n) =>
      n instanceof Element
        ? n.matches(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP
        : NodeFilter.FILTER_ACCEPT,
  });
  const nodes: { node: Text; at: number }[] = [];
  let text = "";
  let block: Element | null = null;
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    const own = n.parentElement?.closest(BLOCK) ?? null;
    if (own !== block) text += "\n"; // 문단이 다르면 이어 붙이지 않는다
    block = own;
    nodes.push({ node: n, at: text.length });
    text += n.data;
  }
  const low = text.toLowerCase();
  const hay = low.length === text.length ? low : text;
  const locate = (pos: number, from: number) => {
    let i = from;
    while (i + 1 < nodes.length && nodes[i + 1].at <= pos) i++;
    return i;
  };
  const out: Range[] = [];
  let hint = 0;
  for (let i = hay.indexOf(q); i !== -1; i = hay.indexOf(q, i + q.length)) {
    hint = locate(i, hint);
    const last = locate(i + q.length - 1, hint);
    const r = document.createRange();
    r.setStart(nodes[hint].node, i - nodes[hint].at);
    r.setEnd(nodes[last].node, i + q.length - nodes[last].at);
    out.push(r);
  }
  return out;
}

/** 목록 검색은 낱말마다 찾는다. 문서 안에서 통째로 안 나오면 가장 긴 낱말로 찾는다. */
export function findRangesLoose(container: HTMLElement, query: string): { query: string; ranges: Range[] } {
  const whole = findRanges(container, query);
  if (whole.length > 0) return { query, ranges: whole };
  const words = query.split(/\s+/).filter(Boolean).sort((a, b) => b.length - a.length);
  for (const w of words) {
    const ranges = findRanges(container, w);
    if (ranges.length > 0) return { query: w, ranges };
  }
  return { query, ranges: [] };
}

interface HighlightRegistryLike {
  set(name: string, h: unknown): void;
  delete(name: string): void;
}
const registry = () => (globalThis as { CSS?: { highlights?: HighlightRegistryLike } }).CSS?.highlights;
const HighlightCtor = () => (globalThis as { Highlight?: new (...r: Range[]) => unknown }).Highlight;

export function paint(ranges: Range[], current: Range | null): void {
  const reg = registry();
  const H = HighlightCtor();
  if (!reg || !H) return;
  if (ranges.length === 0) reg.delete("find");
  else reg.set("find", new H(...ranges));
  if (!current) reg.delete("find-current");
  else reg.set("find-current", new H(current));
}
