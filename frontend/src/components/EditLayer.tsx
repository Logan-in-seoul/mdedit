/**
 * 읽던 자리에서 고치기.
 *
 * 문단이나 표 칸을 두 번 누르면 그 자리의 원본 글이 열리고, 누른 낱말이 골라져 있다.
 * 저장은 그 줄만 바꾼다. 쓰던 글은 저장할 때까지 브라우저에 남아 창이 닫혀도 이어 쓴다.
 */
import { RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api, ApiError, FileContent } from "../lib/api";
import { blockAt, cellSpans, mapSource, nthIndex, putCell, showCell, SourceMap } from "../lib/blocks";
import { elementAtLine } from "../lib/lines";

interface Target {
  kind: "block" | "cell";
  /** 원본 파일 줄 번호 */
  start: number;
  end: number;
  /** 지금 파일에 있는 글 */
  old: string;
  /** 표 칸이면 표 시작 줄(본문 기준)과 행·칸 번호 */
  cell?: { table: number; row: number; col: number };
}

interface Draft {
  target: Target;
  value: string;
  /** 고치던 자리 바로 앞뒤 글. 같은 줄이 여럿일 때 이어 쓸 자리를 가린다. */
  near: [string, string];
}

interface Session extends Target {
  /** 열 때 받은 원본 전체. 서버가 이것과 지금 파일을 견줘 자리를 찾는다. */
  base: string;
  el: HTMLElement;
  host: HTMLElement;
  initial: string;
  value: string;
  select: [number, number];
  /** 누른 자리의 화면 높이. 연 뒤에도 그 줄이 그 높이에 있게 한다. */
  y: number | null;
}

interface Props {
  path: string;
  content: FileContent;
  rendered: unknown;
  bodyRef: RefObject<HTMLDivElement | null>;
  /** 고치는 동안 자동 갱신을 멈추게 알린다 */
  onBusy: (busy: boolean) => void;
  onSaved: (file: FileContent) => Promise<void>;
}

const draftKey = (path: string) => `mdedit:draft:${path}`;
/** 두 번 눌러도 고치기로 넘어가지 않는 것: 누르는 일이 따로 있거나 다른 문서의 글이다 */
const NO_EDIT = "a, button, summary, input, .embed-block, .mermaid, figure, video, .edit-host";

function loadDrafts(path: string): Draft[] {
  try {
    const list = JSON.parse(localStorage.getItem(draftKey(path)) || "[]");
    return Array.isArray(list)
      ? list.filter((d) => typeof d?.value === "string" && typeof d.target?.old === "string" && Array.isArray(d.near))
      : [];
  } catch {
    return [];
  }
}

function sameSpot(a: Target, b: Target): boolean {
  return a.start === b.start && a.old === b.old && a.cell?.col === b.cell?.col && a.kind === b.kind;
}

/** 자리마다 따로 둔다. 다른 문단을 고쳐도 남겨 둔 글은 그대로다. */
function putDraft(path: string, target: Target, next: Draft | null): void {
  const rest = loadDrafts(path).filter((d) => !sameSpot(d.target, target));
  const list = next ? [...rest, next] : rest;
  try {
    if (list.length) localStorage.setItem(draftKey(path), JSON.stringify(list));
    else localStorage.removeItem(draftKey(path));
  } catch {
    /* 저장이 막혀도 고치기는 된다 */
  }
}

/** start(0부터)에서 count줄 앞뒤로 가장 가까운 글 줄 */
function nearLines(lines: string[], start: number, count: number): [string, string] {
  const up = lines.slice(0, start).reverse().find((l) => l.trim()) ?? "";
  const down = lines.slice(start + count).find((l) => l.trim()) ?? "";
  return [up.trim(), down.trim()];
}

/** 알림에 보일 앞부분. 잘랐으면 잘랐다고 보인다. */
function excerpt(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > 40 ? `${flat.slice(0, 40).trimEnd()}…` : flat || "빈 글";
}

/** 본문 바로 아래에서 이 요소가 든 블록 */
function topBlock(body: HTMLElement, el: Element): HTMLElement | null {
  let t: Element | null = el;
  while (t && t.parentElement !== body) t = t.parentElement;
  return t as HTMLElement | null;
}

function lineOf(el: Element): number | null {
  const n = el.getAttribute("data-line") ?? el.querySelector("[data-line]")?.getAttribute("data-line");
  return n ? Number(n) : null;
}

/** 고른 낱말이 요소 안에서 몇 번째로 나온 것인지 */
function pickedWord(el: Element): { word: string; nth: number; y: number } | null {
  const sel = window.getSelection();
  const word = sel?.toString().trim() ?? "";
  if (!sel || !word || word.includes("\n") || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  if (!el.contains(range.startContainer)) return null;
  const before = document.createRange();
  before.selectNodeContents(el);
  before.setEnd(range.startContainer, range.startOffset);
  return { word, nth: before.toString().split(word).length - 1, y: range.getBoundingClientRect?.().top ?? 0 };
}

export function EditLayer({ path, content, rendered, bodyRef, onBusy, onSaved }: Props) {
  const [session, setSession] = useState<Session | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** 저장이 거절됐을 때 지금 파일의 같은 자리에 있는 글 */
  const [theirs, setTheirs] = useState<{ base: string; start: number; end: number; old: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<{ undo: string; text: string; can: boolean; closed?: Draft } | null>(null);
  const [drafts, setDrafts] = useState<Draft[]>(() => loadDrafts(path));
  const draft = drafts[0] ?? null;
  const [hover, setHover] = useState<{ el: HTMLElement; top: number } | null>(null);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const savingRef = useRef(false);
  const sessionRef = useRef<Session | null>(null);
  sessionRef.current = session;
  const mapRef = useRef<{ body: string; map: SourceMap } | null>(null);
  const nextCell = useRef<Target["cell"] | null>(null);
  const offset = content.body_offset ?? 0;

  const sourceMap = useCallback(() => {
    if (mapRef.current?.body !== content.body) mapRef.current = { body: content.body, map: mapSource(content.body) };
    return mapRef.current.map;
  }, [content.body]);

  const close = useCallback(() => {
    const s = sessionRef.current;
    if (!s) return;
    s.host.remove();
    s.el.classList.remove("editing-block", "editing-cell");
    setSession(null);
    setError(null);
    setTheirs(null);
    onBusy(false);
  }, [onBusy]);

  // 문서를 떠나면 자리를 치운다. 쓰던 글은 초안으로 남아 있다.
  useEffect(
    () => () => {
      const s = sessionRef.current;
      s?.host.remove();
      s?.el.classList.remove("editing-block", "editing-cell");
      onBusy(false);
    },
    [onBusy],
  );

  const open = useCallback(
    async (el: HTMLElement, want: Omit<Target, "old">, opt: { value?: string; pick?: ReturnType<typeof pickedWord> } = {}) => {
      if (sessionRef.current) return;
      onBusy(true);
      try {
        const { text } = await api.source(path);
        const old = text.split("\n").slice(want.start - 1, want.end).join("\n");
        const seen = content.body.split("\n").slice(want.start - offset - 1, want.end - offset).join("\n");
        if (old.trim() !== seen.trim()) {
          // 화면이 옛 판이다. 갱신을 풀어 주면 곧 새로 그린다.
          onBusy(false);
          setSaved({ undo: "", text: "문서가 막 바뀌었습니다. 새로 그린 뒤 다시 눌러 주세요", can: false });
          return;
        }
        let initial = old;
        if (want.cell) {
          const row = sourceMap().tables.get(want.cell.table)![want.cell.row];
          const span = cellSpans(old, row.column)[want.cell.col];
          initial = showCell(old.slice(span.from, span.to));
        }
        const kept = loadDrafts(path).find((d) => sameSpot(d.target, { ...want, old }));
        const value = opt.value ?? kept?.value ?? initial;
        const at = opt.pick ? nthIndex(value, opt.pick.word, opt.pick.nth) : -1;
        const select: [number, number] =
          at >= 0 ? [at, at + opt.pick!.word.length] : want.cell ? [0, value.length] : [value.length, value.length];
        const host = document.createElement("div");
        host.className = `edit-host edit-host-${want.kind}`;
        if (want.kind === "cell") {
          el.classList.add("editing-cell");
          el.appendChild(host);
        } else {
          el.classList.add("editing-block");
          el.after(host);
        }
        window.getSelection()?.removeAllRanges();
        setHover(null);
        setSaved(null);
        setSession({ ...want, base: text, old, el, host, initial, value, select, y: opt.pick?.y ?? null });
      } catch (e) {
        onBusy(false);
        setSaved({ undo: "", text: `열지 못했습니다: ${e instanceof Error ? e.message : e}`, can: false });
      }
    },
    [path, content.body, offset, onBusy, sourceMap],
  );

  const openBlock = useCallback(
    (el: HTMLElement, pick?: ReturnType<typeof pickedWord>) => {
      const line = lineOf(el);
      const block = line == null ? null : blockAt(sourceMap(), line);
      if (block) void open(el, { kind: "block", start: block.start + offset, end: block.end + offset }, { pick });
    },
    [offset, open, sourceMap],
  );

  /** 표 칸을 연다. 원본에 없는 칸(짧은 행을 화면이 채운 것)이면 false. */
  const openCell = useCallback(
    (td: HTMLTableCellElement, pick?: ReturnType<typeof pickedWord>) => {
      const table = td.closest("table");
      const start = table ? Number(table.getAttribute("data-line")) : NaN;
      const rowIndex = Array.from(table?.querySelectorAll("tr") ?? []).indexOf(td.parentElement as HTMLTableRowElement);
      const row = sourceMap().tables.get(start)?.[rowIndex];
      if (!row) return false;
      const src = content.body.split("\n")[row.line - 1] ?? "";
      if (!cellSpans(src, row.column)[td.cellIndex]) return false;
      const line = row.line + offset;
      void open(td, { kind: "cell", start: line, end: line, cell: { table: start, row: rowIndex, col: td.cellIndex } }, { pick });
      return true;
    },
    [content.body, offset, open, sourceMap],
  );

  // 두 번 누르기와 연필
  useEffect(() => {
    const body = bodyRef.current;
    if (!body || !rendered) return;
    const onDbl = (e: MouseEvent) => {
      const el = e.target as Element;
      if (document.body.classList.contains("reading-active") || el.closest(NO_EDIT)) return;
      const top = topBlock(body, el);
      if (!top) return;
      const td = el.closest<HTMLTableCellElement>("td, th");
      if (td && openCell(td, pickedWord(td))) return;
      openBlock(top, pickedWord(top));
    };
    const onOver = (e: MouseEvent) => {
      if (sessionRef.current) return;
      const top = topBlock(body, e.target as Element);
      if (!top || top.classList.contains("edit-host") || lineOf(top) == null) return;
      setHover((h) => (h?.el === top ? h : { el: top, top: top.offsetTop }));
    };
    body.addEventListener("dblclick", onDbl);
    body.addEventListener("mouseover", onOver);
    return () => {
      body.removeEventListener("dblclick", onDbl);
      body.removeEventListener("mouseover", onOver);
    };
  }, [bodyRef, rendered, openBlock, openCell]);

  useEffect(() => setHover(null), [rendered]);

  // 고치기가 끝나면 남아 있는 글을 다시 알린다
  useEffect(() => {
    if (!session) setDrafts(loadDrafts(path));
  }, [session, path]);

  const cellElement = useCallback(
    (cell: NonNullable<Target["cell"]>) => {
      const tables = Array.from(bodyRef.current?.querySelectorAll(`table[data-line="${cell.table}"]`) ?? []);
      const table = tables.find((t) => !t.closest(".embed-block"));
      return (table?.querySelectorAll("tr")[cell.row]?.children[cell.col] as HTMLTableCellElement) ?? null;
    },
    [bodyRef],
  );

  // Tab으로 옮겨 갈 칸은 저장한 글이 다시 그려진 뒤에 연다
  useEffect(() => {
    const cell = nextCell.current;
    if (!cell || session) return;
    nextCell.current = null;
    const td = cellElement(cell);
    if (td) openCell(td);
  }, [rendered, session, cellElement, openCell]);

  const commit = useCallback(
    async (then?: Target["cell"], over?: { base: string; start: number; end: number; old: string }) => {
      const s = sessionRef.current;
      const value = areaRef.current?.value ?? s?.value ?? "";
      if (!s || savingRef.current) return;
      nextCell.current = then ?? null;
      const { base, start, end, old } = over ?? s;
      if (value === s.initial && !over) {
        putDraft(path, s, null);
        close();
        return;
      }
      let next = value;
      if (s.cell) {
        const row = sourceMap().tables.get(s.cell.table)![s.cell.row];
        const span = cellSpans(old, row.column)[s.cell.col];
        if (!span) {
          setTheirs(null);
          setError("그 사이 이 표의 칸이 바뀌어 넣을 자리가 없습니다. 쓰던 글은 그대로 있습니다.");
          return;
        }
        next = putCell(old, span, value, row.column);
      }
      // 저장이 도는 동안 친 글은 파일에도 초안에도 안 남으므로 잠근다
      savingRef.current = true;
      if (areaRef.current) areaRef.current.readOnly = true;
      setSaving(true);
      try {
        const r = await api.saveBlock({ path, start, end, base, new: next });
        putDraft(path, s, null);
        close();
        await onSaved(r.file);
        setSaved({ undo: r.undo, text: next ? "저장했습니다" : "지웠습니다", can: true });
      } catch (e) {
        nextCell.current = null;
        if (e instanceof ApiError && e.conflict) {
          const { source, start: from, end: to } = e.conflict;
          const known = source != null && from != null && to != null && (!s.cell || from === to);
          setTheirs(known ? { base: source, start: from, end: to, old: source.split("\n").slice(from - 1, to).join("\n") } : null);
          setError(
            known
              ? "그 사이 이 부분이 파일에서 바뀌어 저장하지 않았습니다. 이 자리에 지금 있는 글입니다."
              : "그 사이 이 부분이 파일에서 바뀌었고 어느 자리인지 확실하지 않아 저장하지 않았습니다. 쓰던 글을 복사해 두고 닫은 뒤 다시 열어 주세요.",
          );
        } else {
          const why = e instanceof ApiError ? e.detail : "저장하지 못했습니다. 앱이 꺼졌는지 확인해 주세요";
          setError(`${why}. 쓰던 글은 그대로 있습니다.`);
        }
      } finally {
        savingRef.current = false;
        if (areaRef.current) areaRef.current.readOnly = false;
        setSaving(false);
      }
    },
    [close, onSaved, path, sourceMap],
  );

  const draftOf = (s: Session, value: string): Draft => {
    const { kind, start, end, old, cell } = s;
    return { target: { kind, start, end, old, cell }, value, near: nearLines(s.base.split("\n"), start - 1, end - start + 1) };
  };

  // Esc는 닫기만 한다. 쓴 글이 있으면 되살릴 길을 남긴다.
  const cancel = () => {
    const s = sessionRef.current;
    if (!s || savingRef.current) return;
    const value = areaRef.current?.value ?? "";
    putDraft(path, s, null);
    close();
    if (value !== s.initial) setSaved({ undo: "", text: `저장하지 않고 닫았습니다: 「${excerpt(value)}」`, can: false, closed: draftOf(s, value) });
  };

  const undo = useCallback(async () => {
    if (!saved?.can) return;
    try {
      const r = await api.undoEdit(path, saved.undo);
      await onSaved(r.file);
      setSaved({ undo: "", text: "되돌렸습니다", can: false });
    } catch (e) {
      setSaved({ undo: "", text: e instanceof ApiError ? e.detail : "되돌리지 못했습니다", can: false });
    }
  }, [onSaved, path, saved]);

  // 저장한 뒤 Ctrl/Cmd+Z는 저장을 되돌린다. 글을 쓰는 중이면 입력 칸의 되돌리기에 맡긴다.
  useEffect(() => {
    if (!saved) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (!saved.can || !(e.metaKey || e.ctrlKey) || e.shiftKey || e.key.toLowerCase() !== "z") return;
      if (t && /^(input|textarea)$/i.test(t.tagName)) return;
      e.preventDefault();
      void undo();
    };
    window.addEventListener("keydown", onKey);
    const timer = window.setTimeout(() => setSaved(null), 8000);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.clearTimeout(timer);
    };
  }, [saved, undo]);

  const fit = () => {
    const a = areaRef.current;
    if (!a) return;
    a.style.height = "auto";
    // 칸보다 긴 글을 쓸 때만 옆으로 넓힌다. 처음부터 넓히면 이웃 칸을 가린다.
    const cell = a.closest<HTMLElement>(".edit-host-cell");
    if (cell && a.value !== a.defaultValue && a.scrollHeight > cell.offsetHeight + 4) cell.style.minWidth = "180px";
    a.style.height = `${a.scrollHeight + 2}px`;
  };

  // 열리면 누른 낱말을 고르고, 그 줄을 누르던 높이에 둔다
  useLayoutEffect(() => {
    const a = areaRef.current;
    if (!session || !a) return;
    fit();
    a.focus({ preventScroll: true });
    a.setSelectionRange(...session.select);
    const main = a.closest<HTMLElement>(".main");
    if (session.kind !== "block" || session.y == null || !main) {
      a.scrollIntoView?.({ block: "nearest" });
      return;
    }
    const probe = a.cloneNode() as HTMLTextAreaElement;
    probe.value = a.value.slice(0, session.select[0]);
    probe.style.height = "0";
    a.after(probe);
    const caret = a.getBoundingClientRect().top + probe.scrollHeight - 40;
    probe.remove();
    main.scrollTop += caret - session.y;
  }, [session]);

  const resume = (d: Draft) => {
    const { target, value, near } = d;
    const lines = content.body.split("\n");
    const oldLines = target.old.split("\n");
    // 그 사이 글이 늘거나 줄었을 수 있어 옛 글과 앞뒤 글이 모두 맞는 자리를 찾는다. 여럿이면 어디인지 모른다.
    const spots = lines
      .map((_, i) => i)
      .filter((i) => oldLines.every((l, k) => (lines[i + k] ?? "").trimEnd() === l.trimEnd()));
    const fit = spots.filter((i) => {
      const [up, down] = nearLines(lines, i, oldLines.length);
      return (up === near[0] || (i === 0 && offset > 0)) && down === near[1];
    });
    const at = spots.length === 1 ? spots[0] : fit.length === 1 ? fit[0] : -1;
    const el = at < 0 ? null : elementAtLine(bodyRef.current!, at + 1);
    const start = at + 1 + offset;
    const cell = target.cell && { ...target.cell, table: target.cell.table + start - target.start };
    const place = !el ? null : cell ? cellElement(cell) : topBlock(bodyRef.current!, el);
    if (place) {
      putDraft(path, target, null);
      place.scrollIntoView({ block: "center" });
      const next = { kind: target.kind, start, end: start + oldLines.length - 1, cell };
      putDraft(path, { ...next, old: target.old }, { target: { ...next, old: target.old }, value, near });
      void open(place, next, { value });
      return;
    }
    // 고치던 자리를 모른다. 글이라도 건진다. 복사가 막히면 초안을 남겨 둔다.
    void navigator.clipboard?.writeText(value).then(
      () => {
        putDraft(path, target, null);
        setDrafts(loadDrafts(path));
        setSaved({ undo: "", text: "고치던 자리를 찾지 못해, 쓰던 글을 복사해 두었습니다", can: false });
      },
      () => setSaved({ undo: "", text: "고치던 자리를 찾지 못했습니다. 글은 남겨 두었습니다", can: false }),
    );
  };

  const step = (back: boolean): Target["cell"] | undefined => {
    const c = session?.cell;
    if (!c) return undefined;
    const row = cellElement(c)?.parentElement?.children.length ?? 0;
    const col = c.col + (back ? -1 : 1);
    if (col >= 0 && col < row) return { ...c, col };
    return { ...c, row: c.row + (back ? -1 : 1), col: back ? row - 1 : 0 };
  };

  const actions = session && (
    <>
      {error && (
        <div className="edit-error" role="alert">
          {error}
          {theirs != null && <pre className="edit-theirs">{theirs.old}</pre>}
        </div>
      )}
      <div className="edit-actions">
        {theirs != null ? (
          <button type="button" className="edit-save" disabled={saving} onClick={() => void commit(undefined, theirs)}>
            내 글로 바꾸기
          </button>
        ) : (
          <button type="button" className="edit-save" disabled={saving} onClick={() => void commit()}>
            저장 <kbd>{session.cell ? "Enter" : "⌘ Enter"}</kbd>
          </button>
        )}
        <button type="button" onClick={cancel}>
          {theirs != null ? "파일 글 두기" : "취소"} <kbd>Esc</kbd>
        </button>
        {session.cell && theirs == null && <span className="edit-hint">Tab 옆 칸</span>}
      </div>
    </>
  );

  return (
    <>
      {hover && !session && (
        <button
          type="button"
          className="edit-pencil"
          style={{ top: hover.top }}
          onClick={() => openBlock(hover.el)}
          title="고치기 (글을 두 번 눌러도 됩니다)"
          aria-label="이 문단 고치기"
        >
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
            <path d="M11.2 2.3l2.5 2.5-8.3 8.3-3 .5.5-3z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
          </svg>
        </button>
      )}
      {session &&
        createPortal(
          <>
            <textarea
              ref={areaRef}
              rows={1}
              defaultValue={session.value}
              spellCheck={false}
              aria-label={session.cell ? "표 칸 고치기" : "문단 고치기"}
              onInput={(e) => {
                fit();
                putDraft(path, session, draftOf(session, e.currentTarget.value));
              }}
              onKeyDown={(e) => {
                // 한글을 조합하는 중의 Enter. 사파리 계열은 조합이 끝난 뒤 229로 보낸다.
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                const mod = e.metaKey || e.ctrlKey;
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  cancel();
                } else if (mod && (e.key === "Enter" || e.key.toLowerCase() === "s")) {
                  e.preventDefault();
                  void commit();
                } else if (session.cell && e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void commit();
                } else if (session.cell && e.key === "Tab") {
                  e.preventDefault();
                  void commit(step(e.shiftKey));
                }
              }}
            />
            {!session.cell && actions}
          </>,
          session.host,
        )}
      {/* 표 칸의 단추는 아래에 둔다. 칸 옆에 두면 견줘 볼 이웃 칸을 가린다 */}
      {session?.cell && <div className="edit-panel">{actions}</div>}
      {(saved || (draft && !session)) && (
        <div className="edit-toast" role="status">
          {saved ? (
            <>
              {saved.text}
              {saved.can && <button type="button" onClick={() => void undo()}>되돌리기</button>}
              {saved.closed && (
                <button type="button" className="edit-save" onClick={() => { const d = saved.closed!; setSaved(null); resume(d); }}>
                  되살리기
                </button>
              )}
            </>
          ) : (
            <>
              <span className="edit-toast-text">
                저장하지 않은 글: 「{excerpt(draft!.value)}」{drafts.length > 1 && ` 외 ${drafts.length - 1}건`}
              </span>
              <button type="button" className="edit-save" onClick={() => resume(draft!)}>이어 쓰기</button>
              <button type="button" className="edit-quiet" onClick={() => { putDraft(path, draft!.target, null); setDrafts(loadDrafts(path)); }}>버리기</button>
            </>
          )}
        </div>
      )}
    </>
  );
}
