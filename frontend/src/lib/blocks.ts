/**
 * 화면의 블록과 표 칸을 원본 글의 자리로 잇는다.
 * 원본은 여기서 읽기만 한다. 쓰기는 서버가 그 줄만 바꾼다(backend/app/edit.py).
 */
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkFrontmatter from "remark-frontmatter";
import remarkMath from "remark-math";
import { visit } from "unist-util-visit";
import type { Root, Table } from "mdast";

export interface Block {
  /** 본문 기준 줄 번호 (1부터, 양 끝 포함) */
  start: number;
  end: number;
  type: string;
}

export interface CellSpan {
  /** 줄 안에서 칸 글자가 놓인 자리. 앞뒤 공백은 뺀다. */
  from: number;
  to: number;
}

const parser = unified().use(remarkParse).use(remarkFrontmatter, ["yaml"]).use(remarkGfm).use(remarkMath);

export interface SourceMap {
  blocks: Block[];
  /** 표 시작 줄 → 행마다 원본 줄과 표가 시작하는 칸(목록·인용 안의 표는 들여쓰기가 있다) */
  tables: Map<number, { line: number; column: number }[]>;
}

export function mapSource(body: string): SourceMap {
  const tree = parser.parse(body) as Root;
  const blocks = tree.children.flatMap((n) =>
    n.position ? [{ start: n.position.start.line, end: n.position.end.line, type: n.type }] : [],
  );
  const tables: SourceMap["tables"] = new Map();
  visit(tree, "table", (t: Table) => {
    if (!t.position) return;
    tables.set(
      t.position.start.line,
      t.children.map((r) => ({ line: r.position!.start.line, column: r.position!.start.column - 1 })),
    );
  });
  return { blocks, tables };
}

export function blockAt(map: SourceMap, line: number): Block | null {
  return map.blocks.find((b) => b.start <= line && line <= b.end) ?? null;
}

/** 표 한 줄을 칸으로 나눈다. `\|`는 글자다. */
export function cellSpans(row: string, column = 0): CellSpan[] {
  const bars: number[] = [];
  for (let i = column; i < row.length; i++) {
    if (row[i] === "\\") i++;
    else if (row[i] === "|") bars.push(i);
  }
  const edges = [...bars];
  if (row.slice(column, bars[0] ?? row.length).trim() !== "") edges.unshift(column - 1);
  if (bars.length === 0 || row.slice(bars[bars.length - 1] + 1).trim() !== "") edges.push(row.length);
  const out: CellSpan[] = [];
  for (let k = 0; k + 1 < edges.length; k++) {
    const a = edges[k] + 1;
    const raw = row.slice(a, edges[k + 1]);
    const lead = raw.length - raw.trimStart().length;
    // 빈 칸이면 앞 공백 하나 뒤에 쓴다
    if (raw.trim() === "") out.push({ from: a + Math.min(1, raw.length), to: a + Math.min(1, raw.length) });
    else out.push({ from: a + lead, to: a + raw.trimEnd().length });
  }
  return out;
}

/** 표에서 `\\`는 역빗금 한 쌍, `\|`는 글자 막대다. 짝을 지켜 읽어야 저장할 때 같은 글로 돌아간다. */
export function showCell(src: string): string {
  return src.replace(/\\([\\|])/g, (pair, c) => (c === "|" ? "|" : pair));
}

/** 칸 글자를 원본 줄에 끼운다. 칸 밖의 공백과 정렬은 그대로 두고, 무엇을 써도 칸 수가 바뀌지 않게 한다. */
export function putCell(row: string, span: CellSpan, value: string, column = 0): string {
  const safe = value
    .trim()
    .replace(/\r?\n/g, "<br>")
    .replace(/\\\\|\\\||\|/g, (m) => (m === "|" ? "\\|" : m === "\\|" ? "\\\\\\|" : m));
  const head = row.slice(0, span.from);
  const tail = row.slice(span.to);
  if (!safe) {
    // 바깥 막대가 없는 표에서 끝 칸을 비우면 칸이 사라지므로 막대를 세운다
    const open = head.slice(column).trim() === "" ? "| " : "";
    const shut = tail.trim() === "" ? " |" : "";
    return head + open + tail + shut;
  }
  // 빈 칸 `||`이나 역빗금으로 끝난 글은 다음 막대에 붙으면 안 된다
  const pad = tail.startsWith("|") && (span.from === span.to || safe.endsWith("\\")) ? " " : "";
  // 바깥 막대가 없는 표의 첫 칸이 목록, 제목, 수식 표시로 시작하면 그 행이 표에서 떨어져 나간다.
  // 표시를 하나씩 세지 않고, 글자나 숫자로 시작하지 않으면 모두 막대를 세운다.
  const bar = head.slice(column).trim() === "" && /^(\d+[.)]|[^\p{L}\p{N}])/u.test(safe) ? "| " : "";
  return head + bar + safe + pad + tail;
}

/** 행이 old에서 now로 바뀐 뒤에도 col번째가 같은 칸인지. 칸 수가 다르거나, 그 칸과 다른 칸이 함께 바뀌었으면 모른다. */
export function sameCell(old: string, now: string, col: number, column = 0): boolean {
  const cells = (row: string) => cellSpans(row, column).map((c) => row.slice(c.from, c.to));
  const a = cells(old);
  const b = cells(now);
  if (a.length !== b.length || col >= a.length) return false;
  return a[col] === b[col] || a.every((c, i) => i === col || c === b[i]);
}

/** 원본에서 word가 nth번째로 나오는 자리. 없으면 있는 것 가운데 마지막, 아예 없으면 -1. */
export function nthIndex(text: string, word: string, nth: number): number {
  if (!word) return -1;
  let at = -1;
  for (let i = text.indexOf(word), n = 0; i !== -1 && n <= nth; i = text.indexOf(word, i + word.length), n++) at = i;
  return at;
}
