/** 저장하지 않은 글. 자리마다 따로 두고, 문서가 바뀐 뒤에는 그 자리가 확실할 때만 이어 준다. */

export interface Target {
  kind: "block" | "cell";
  /** 원본 파일의 줄 범위(1부터) */
  start: number;
  end: number;
  old: string;
  /** 표 칸이면 표 시작 줄(본문 기준)과 행·칸 번호 */
  cell?: { table: number; row: number; col: number };
}

export interface Draft {
  target: Target;
  value: string;
  /** 고치던 자리 바로 앞뒤 글 */
  near: [string, string];
  /** 고치던 글과 똑같은 글이 문서에 있던 개수 */
  total: number;
}

const draftKey = (path: string) => `mdedit:draft:${path}`;

export function loadDrafts(path: string): Draft[] {
  try {
    const list = JSON.parse(localStorage.getItem(draftKey(path)) || "[]");
    return Array.isArray(list)
      ? list.filter(
          (d) =>
            typeof d?.value === "string" &&
            typeof d.target?.old === "string" &&
            Array.isArray(d.near) &&
            typeof d.total === "number",
        )
      : [];
  } catch {
    return [];
  }
}

function sameDraft(a: Draft, b: Draft): boolean {
  const key = (d: Draft) => JSON.stringify([d.target.kind, d.target.start, d.target.old, d.target.cell?.col, d.near]);
  return key(a) === key(b);
}

/** d 자리의 글을 value로 남긴다. null이면 지운다. 다른 자리의 글은 그대로다. */
export function putDraft(path: string, d: Draft, value: string | null): void {
  const list = loadDrafts(path).filter((x) => !sameDraft(x, d));
  if (value != null) list.push({ ...d, value });
  try {
    if (list.length) localStorage.setItem(draftKey(path), JSON.stringify(list));
    else localStorage.removeItem(draftKey(path));
  } catch {
    /* 저장이 막혀도 고치기는 된다 */
  }
}

/** at(0부터)에서 count줄 앞뒤로 가장 가까운 글 줄 */
function nearLines(lines: string[], at: number, count: number): [string, string] {
  const up = lines.slice(0, at).reverse().find((l) => l.trim()) ?? "";
  const down = lines.slice(at + count).find((l) => l.trim()) ?? "";
  return [up.trim(), down.trim()];
}

function spotsOf(lines: string[], old: string): number[] {
  const part = old.split("\n");
  return lines.map((_, i) => i).filter((i) => part.every((l, k) => (lines[i + k] ?? "").trimEnd() === l.trimEnd()));
}

/** lines는 본문의 줄, at은 고치는 글이 시작하는 자리(0부터) */
export function newDraft(target: Target, lines: string[], at: number, value: string): Draft {
  return {
    target,
    value,
    near: nearLines(lines, at, target.old.split("\n").length),
    total: spotsOf(lines, target.old).length,
  };
}

/**
 * 고치던 자리가 지금 본문의 몇째 줄인지(0부터). 확실하지 않으면 -1.
 * 같은 글이 여럿이던 문서에서는 개수가 그대로이고 앞뒤 글까지 맞는 곳이 하나일 때만 안다.
 * 개수가 달라졌으면 고치던 글이 바뀌고 쌍둥이만 남은 것일 수 있다.
 */
export function placeOf(d: Draft, lines: string[]): number {
  const spots = spotsOf(lines, d.target.old);
  if (spots.length !== d.total) return -1;
  if (spots.length === 1) return spots[0];
  const count = d.target.old.split("\n").length;
  const fit = spots.filter((i) => nearLines(lines, i, count).every((l, k) => l === d.near[k]));
  return fit.length === 1 ? fit[0] : -1;
}
