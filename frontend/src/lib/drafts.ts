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
  id: string;
  target: Target;
  value: string;
  /** 고치던 글 바로 위와 아래로, 문서에 한 번뿐인 줄까지의 글. 그 사이가 그대로일 때만 같은 자리다. */
  above: string[];
  below: string[];
  /** 한 번뿐인 줄이 없어 문서 처음이나 끝까지 간 것 */
  top: boolean;
  bottom: boolean;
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
            typeof d.id === "string" &&
            Array.isArray(d.above) &&
            Array.isArray(d.below),
        )
      : [];
  } catch {
    return [];
  }
}

/** 저장하지 않은 글이 남은 다른 문서 */
export function otherDraftPaths(path: string): string[] {
  try {
    return Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i) ?? "")
      .filter((k) => k.startsWith(draftKey("")))
      .map((k) => k.slice(draftKey("").length))
      .filter((p) => p !== path && loadDrafts(p).length > 0);
  } catch {
    return [];
  }
}

/** d의 글을 value로 남긴다. null이면 지운다. 번호가 다른 글은 건드리지 않는다. */
export function putDraft(path: string, d: Draft, value: string | null): void {
  const list = loadDrafts(path).filter((x) => x.id !== d.id);
  if (value != null) list.push({ ...d, value });
  try {
    if (list.length) localStorage.setItem(draftKey(path), JSON.stringify(list));
    else localStorage.removeItem(draftKey(path));
  } catch {
    /* 저장이 막혀도 고치기는 된다 */
  }
}

/** 줄 끝 공백과 문서 끝 빈 줄은 견주지 않는다 */
function tidy(lines: string[]): string[] {
  const out = lines.map((l) => l.trimEnd());
  while (out.length && !out[out.length - 1]) out.pop();
  return out;
}

function counts(lines: string[]): Map<string, number> {
  const n = new Map<string, number>();
  for (const l of lines) n.set(l, (n.get(l) ?? 0) + 1);
  return n;
}

/** body는 본문의 줄, at은 고치는 글이 시작하는 자리(0부터). id를 주면 그 글을 이어 간다. */
export function newDraft(target: Target, body: string[], at: number, value: string, id?: string): Draft {
  const lines = tidy(body);
  const n = counts(lines);
  const once = (i: number) => lines[i] !== "" && n.get(lines[i]) === 1;
  const stop = at + target.old.split("\n").length;
  let up = at - 1;
  while (up >= 0 && !once(up)) up--;
  let down = stop;
  while (down < lines.length && !once(down)) down++;
  return {
    id: id ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`,
    target,
    value,
    above: lines.slice(Math.max(up, 0), at),
    below: lines.slice(stop, down + 1),
    top: up < 0,
    bottom: down >= lines.length,
  };
}

/**
 * 고치던 자리가 지금 본문의 몇째 줄인지(0부터). 확실하지 않으면 -1.
 * 서버의 _locate와 같은 규칙이다. 글이 같다는 것만으로는 잇지 않는다.
 */
export function placeOf(d: Draft, body: string[]): number {
  const lines = tidy(body);
  const n = counts(lines);
  const part = [...d.above, ...d.target.old.split("\n").map((l) => l.trimEnd()), ...d.below];
  if (!d.top && n.get(d.above[0]) !== 1) return -1;
  if (!d.bottom && n.get(d.below[d.below.length - 1]) !== 1) return -1;
  const from = d.top ? 0 : lines.indexOf(d.above[0]);
  if (d.bottom && from + part.length !== lines.length) return -1;
  return part.every((l, k) => lines[from + k] === l) ? from + d.above.length : -1;
}
