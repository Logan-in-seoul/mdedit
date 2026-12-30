/**
 * 읽던 자리에서 고치기.
 *
 * 문단이나 표 칸을 두 번 누르면 그 자리의 원본 글이 열리고, 누른 낱말이 골라져 있다.
 * 저장은 그 줄만 바꾼다. 쓰던 글은 저장할 때까지 브라우저에 남아 창이 닫혀도 이어 쓴다.
 */
import { RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { tellSaveState } from "./SaveState";
import { api, ApiError, FileContent } from "../lib/api";
import { blockAt, cellSpans, mapSource, nthIndex, putCell, sameCell, showCell, SourceMap } from "../lib/blocks";
import { loadDrafts, otherDraftPaths, newDraft, placeOf, putDraft, type Draft, type Target } from "../lib/drafts";
import { elementAtLine } from "../lib/lines";

interface Session extends Target {
  /** 열 때 받은 원본 전체. 서버가 이것과 지금 파일을 견줘 자리를 찾는다. */
  base: string;
  /** 쓰던 글을 남길 자리 */
  draft: Draft;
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
  /** 다른 문서로 가기 */
  onOpen?: (path: string) => void;
}

/** 두 번 눌러도 고치기로 넘어가지 않는 것: 누르는 일이 따로 있거나 다른 문서의 글이다 */
const NO_EDIT = "a, button, summary, input, .embed-block, .mermaid, figure, video, .edit-host";

/** 「나중에」를 누른 문서. 앱을 다시 켜면 다시 알린다. */
const dismissed = new Set<string>();

/** 알림에 보일 앞부분. 잘랐으면 잘랐다고 보인다. */
function excerpt(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > 40 ? `${flat.slice(0, 40).trimEnd()}…` : flat || "빈 글";
}

/** 원본에서 잘라 낸 본문과 서버가 준 본문이 같은지. 서버는 첫 줄 앞과 끝의 공백을 뗀다. 앞의 빈 줄은 줄 번호를 밀므로 다른 것이다. */
function sameBody(raw: string, body: string): boolean {
  // 공백으로 치는 글자가 서버와 브라우저가 달라(BOM, U+0085) 양쪽을 같은 규칙으로 뗀다
  const bare = (s: string) => s.replace(/^(?:(?!\n)[\s\x1c-\x1f\x85])+/, "").replace(/[\s\x1c-\x1f\x85]+$/, "");
  return bare(raw) === bare(body);
}

/** 본문 바로 아래에서 이 요소가 든 블록 */
function topBlock(body: HTMLElement, el: Element): HTMLElement | null {
  let t: Element | null = el;
  while (t && t.parentElement !== body) t = t.parentElement;
  return t as HTMLElement | null;
}

function lineOf(el: Element): number | null {
  // 각주 묶음은 여러 줄의 글을 모은 것이라 한 줄로 짚을 수 없다. 잘못된 각주를 여느니 열지 않는다.
  if (el.classList.contains("footnotes")) return null;
  const n = el.getAttribute("data-line") ?? el.querySelector("[data-line]")?.getAttribute("data-line");
  return n ? Number(n) : null;
}

/** 할 일 줄의 네모만 뒤집는다. 할 일 줄이 아니면 null. */
export function toggleTask(line: string): string | null {
  const m = /^((?:\s|>|[-*+]\s|\d+[.)]\s)*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\][\s\S]*)$/.exec(line);
  return m ? m[1] + (m[2] === " " ? "x" : " ") + m[3] : null;
}

/**
 * 목록 줄 끝에서 Enter를 치면 다음 줄에 넣을 글머리. 목록 줄이 아니면 null.
 * 글머리만 있는 빈 줄이면 빈 글을 주고, 부르는 쪽이 그 줄을 비운다.
 */
export function nextBullet(line: string): string | null {
  const m = /^((?:\s|>)*)([-*+]|(\d+)([.)]))(\s+)(\[[ xX]\]\s+)?(.*)$/.exec(line);
  if (!m) return null;
  if (!m[7].trim()) return "";
  return m[1] + (m[3] ? `${Number(m[3]) + 1}${m[4]}` : m[2]) + m[5] + (m[6] ? "[ ] " : "");
}

/** 입력 칸에 글을 넣는다. 칸의 되돌리기(⌘Z)가 이어지도록 브라우저의 입력으로 넣는다. */
function insertText(a: HTMLTextAreaElement, from: number, to: number, text: string) {
  a.setSelectionRange(from, to);
  if (document.execCommand?.(text ? "insertText" : "delete", false, text)) return;
  a.setRangeText(text, from, to, "end");
  a.dispatchEvent(new Event("input", { bubbles: true }));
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

export function EditLayer({ path, content, rendered, bodyRef, onBusy, onSaved, onOpen }: Props) {
  const [session, setSession] = useState<Session | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** 저장이 거절됐을 때 지금 파일의 같은 자리에 있는 글 */
  const [theirs, setTheirs] = useState<{ base: string; start: number; end: number; old: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<{ undo: string; text: string; can: boolean } | null>(null);
  const [drafts, setDrafts] = useState<Draft[]>(() => loadDrafts(path));
  const draft = drafts[0] ?? null;
  /** 쓰다 만 글이 남은 다른 문서. 떠나온 뒤에도 그 글이 저장되지 않은 것을 알게 한다. */
  const [left, setLeft] = useState<string | null>(() => otherDraftPaths(path).find((p) => !dismissed.has(p)) ?? null);
  const [hover, setHover] = useState<{ el: HTMLElement; top: number } | null>(null);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const savingRef = useRef(false);
  /** 파일을 읽어 오는 중. 그 사이 다른 칸을 눌러도 칸이 둘 열리지 않게 한다. */
  const openingRef = useRef(false);
  const sessionRef = useRef<Session | null>(null);
  sessionRef.current = session;
  const mapRef = useRef<{ body: string; map: SourceMap } | null>(null);
  /** Tab으로 옮겨 갈 칸. 지금 그려진 본문의 줄 번호라야 한다. */
  const [nextCell, setNextCell] = useState<Target["cell"] | null>(null);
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
    sessionRef.current = null; // 바로 이어 다른 자리를 열 수 있게 한다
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
    async (el: HTMLElement, want: Omit<Target, "old">, opt: { kept?: Draft; pick?: ReturnType<typeof pickedWord> } = {}) => {
      if (sessionRef.current || openingRef.current) return;
      openingRef.current = true;
      onBusy(true);
      try {
        const { text } = await api.source(path);
        const old = text.split("\n").slice(want.start - 1, want.end).join("\n");
        // 줄 하나만 견주면 똑같은 행이 그 줄로 밀려온 것을 놓친다. 화면이 그린 본문 전체와 같을 때만 연다.
        if (!sameBody(text.split("\n").slice(offset).join("\n"), content.body)) {
          await onSaved(await api.peek(path));
          onBusy(false);
          setSaved({ undo: "", text: "문서가 막 바뀌어 새로 그렸습니다. 고칠 자리를 다시 눌러 주세요", can: false });
          return;
        }
        let initial = old;
        if (want.cell) {
          const row = sourceMap().tables.get(want.cell.table)![want.cell.row];
          const span = cellSpans(old, row.column)[want.cell.col];
          initial = showCell(old.slice(span.from, span.to));
        }
        const lines = text.split("\n").slice(offset);
        const at0 = want.start - offset - 1;
        const kept =
          opt.kept ??
          loadDrafts(path).find(
            (d) =>
              d.target.kind === want.kind &&
              d.target.cell?.col === want.cell?.col &&
              d.target.old === old &&
              placeOf(d, lines) === at0,
          );
        const value = kept?.value ?? initial;
        const { kind, start, end, cell } = want;
        const draft = newDraft({ kind, start, end, old, cell }, lines, at0, value, kept?.id);
        if (kept) putDraft(path, draft, value); // 줄 번호가 달라졌을 수 있어 지금 자리로 옮겨 적는다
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
        const next = { ...want, base: text, old, draft, el, host, initial, value, select, y: opt.pick?.y ?? null };
        sessionRef.current = next;
        setSession(next);
      } catch (e) {
        onBusy(false);
        setSaved({ undo: "", text: `열지 못했습니다: ${e instanceof Error ? e.message : e}`, can: false });
      } finally {
        openingRef.current = false;
      }
    },
    [path, content.body, offset, onBusy, onSaved, sourceMap],
  );

  const openBlock = useCallback(
    (el: HTMLElement, pick?: ReturnType<typeof pickedWord>) => {
      const line = lineOf(el);
      const block = line == null ? null : blockAt(sourceMap(), line);
      // 열 수 없으면 까닭을 말한다. 두 번 눌렀는데 아무 일이 없으면 고장으로 보인다.
      if (!block) setSaved({ undo: "", text: "이 부분은 여기서 고칠 수 없습니다. 파일을 다른 편집기로 열어 주세요", can: false });
      else void open(el, { kind: "block", start: block.start + offset, end: block.end + offset }, { pick });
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
      const now = sessionRef.current;
      if (now) {
        // 고친 것이 없으면 닫고 새 자리를 연다. 있으면 쓰던 칸으로 돌아가 먼저 정하게 한다.
        if ((areaRef.current?.value ?? now.value) !== now.initial || savingRef.current) {
          areaRef.current?.focus();
          areaRef.current?.scrollIntoView?.({ block: "nearest" });
          setError("고치던 글이 있습니다. 저장하거나 취소한 뒤 다른 곳을 고쳐 주세요.");
          return;
        }
        close();
      }
      const td = el.closest<HTMLTableCellElement>("td, th");
      if (td && openCell(td, pickedWord(td))) return;
      openBlock(top, pickedWord(top));
    };
    const onOver = (e: MouseEvent) => {
      if (sessionRef.current) return;
      const top = topBlock(body, e.target as Element);
      if (!top || top.classList.contains("edit-host") || lineOf(top) == null) return;
      // 화면보다 긴 목록이나 표는 보이는 곳에 연필을 둔다
      const main = body.closest(".main");
      const above = main ? main.getBoundingClientRect().top + 56 - top.getBoundingClientRect().top : 0;
      const at = top.offsetTop + Math.max(0, Math.min(above, top.offsetHeight - 28));
      setHover((h) => (h?.el === top && h.top === at ? h : { el: top, top: at }));
    };
    body.addEventListener("dblclick", onDbl);
    body.addEventListener("mouseover", onOver);
    return () => {
      body.removeEventListener("dblclick", onDbl);
      body.removeEventListener("mouseover", onOver);
    };
  }, [bodyRef, rendered, openBlock, openCell, close]);

  // 할 일 네모. 그려 준 네모는 누를 수 없게 나오므로 여기서 푼다. 끼워 넣은 다른 문서의 것은 두고 본다.
  useEffect(() => {
    const body = bodyRef.current;
    if (!body || !rendered) return;
    const boxes = Array.from(body.querySelectorAll<HTMLInputElement>('li > input[type="checkbox"], li > p > input[type="checkbox"]')).filter(
      (b) => !b.closest(".embed-block"),
    );
    const tick = async (e: Event) => {
      e.preventDefault(); // 파일에 쓰인 뒤에 바꿔 그린다
      const line = Number((e.currentTarget as Element).closest("li")?.getAttribute("data-line"));
      if (!line || sessionRef.current || openingRef.current || savingRef.current) return;
      openingRef.current = true;
      onBusy(true);
      try {
        const { text } = await api.source(path);
        if (!sameBody(text.split("\n").slice(offset).join("\n"), content.body)) {
          await onSaved(await api.peek(path));
          setSaved({ undo: "", text: "문서가 막 바뀌어 새로 그렸습니다. 다시 눌러 주세요", can: false });
          return;
        }
        const at = line + offset;
        const old = text.split("\n")[at - 1];
        const next = toggleTask(old);
        if (next == null) return;
        const r = await api.saveBlock({ path, start: at, end: at, base: text, new: next });
        await onSaved(r.file);
        setSavedAt(new Date());
        setSaved({ undo: r.undo, text: "저장했습니다", can: true });
      } catch (err) {
        const why = err instanceof ApiError ? err.detail : "앱이 꺼졌는지 확인해 주세요";
        setSaved({ undo: "", text: `네모를 바꾸지 못했습니다. ${why}`, can: false });
      } finally {
        openingRef.current = false;
        onBusy(false);
      }
    };
    boxes.forEach((b) => {
      b.disabled = false;
      b.addEventListener("click", tick);
    });
    return () => boxes.forEach((b) => b.removeEventListener("click", tick));
  }, [bodyRef, rendered, content.body, offset, onBusy, onSaved, path]);

  useEffect(() => setHover(null), [rendered]);

  // 저장됐는지를 문서 위에 남긴다. 남은 글이 있으면 저장 안 된 것이다.
  const [typed, setTyped] = useState(false);
  const [savedAt, setSavedAt] = useState<Date>();
  useEffect(() => {
    if (!session) setTyped(false);
    else setTyped(session.value !== session.initial);
  }, [session]);
  const dirty = typed || drafts.some((d) => d.id !== session?.draft.id);
  useEffect(() => tellSaveState({ path, dirty, at: savedAt }), [path, dirty, savedAt]);

  // 고치기가 끝나면 남아 있는 글을 다시 알린다
  useEffect(() => {
    if (session) dismissed.delete(path); // 새로 쓰기 시작했으면 떠날 때 다시 알린다
    else setDrafts(loadDrafts(path));
  }, [session, path]);

  const cellElement = useCallback(
    (cell: NonNullable<Target["cell"]>) => {
      const tables = Array.from(bodyRef.current?.querySelectorAll(`table[data-line="${cell.table}"]`) ?? []);
      const table = tables.find((t) => !t.closest(".embed-block"));
      return (table?.querySelectorAll("tr")[cell.row]?.children[cell.col] as HTMLTableCellElement) ?? null;
    },
    [bodyRef],
  );

  useEffect(() => {
    if (!nextCell || session) return;
    setNextCell(null);
    const td = cellElement(nextCell);
    if (td) openCell(td);
  }, [nextCell, session, cellElement, openCell]);

  const commit = useCallback(
    async (then?: Target["cell"], over?: { base: string; start: number; end: number; old: string }) => {
      const s = sessionRef.current;
      const value = areaRef.current?.value ?? s?.value ?? "";
      if (!s || savingRef.current) return;
      const { base, start, end, old } = over ?? s;
      if (value === s.initial && !over) {
        putDraft(path, s.draft, null);
        close();
        setNextCell(then ?? null);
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
        putDraft(path, s.draft, null);
        close();
        await onSaved(r.file);
        setSavedAt(new Date());
        // 고치는 사이 다른 곳도 바뀌었으면 옛 줄 번호의 표가 다른 표일 수 있다. 우리 글만 바뀌었을 때만 옮겨 간다.
        const mine = s.base.split("\n");
        mine.splice(s.start - 1, s.end - s.start + 1, ...next.split("\n"));
        const same = sameBody(mine.slice(offset).join("\n"), r.file.body);
        if (then && same) setNextCell(then);
        const done = next ? "저장했습니다" : "지웠습니다";
        setSaved({
          undo: r.undo,
          text: then && !same ? `${done}. 그 사이 문서가 바뀌어 다음 칸은 열지 않았습니다` : done,
          can: true,
        });
      } catch (e) {
        if (e instanceof ApiError && e.conflict) {
          const { source, start: from, end: to } = e.conflict;
          const now = source != null && from != null && to != null ? source.split("\n").slice(from - 1, to).join("\n") : null;
          const column = s.cell ? sourceMap().tables.get(s.cell.table)![s.cell.row].column : 0;
          const known = now != null && (!s.cell || (from === to && sameCell(s.old, now, s.cell.col, column)));
          setTheirs(known ? { base: source!, start: from!, end: to!, old: now } : null);
          setError(
            known
              ? "그 사이 이 부분이나 바로 옆이 파일에서 바뀌어 저장하지 않았습니다. 「내 글로 바꾸기」를 누르면 여기 보이는 글 전체를 바꿉니다."
              : "그 사이 이 부분이나 바로 옆이 파일에서 바뀌었고 어느 자리인지 확실하지 않아 저장하지 않았습니다. 쓰던 글을 복사해 두고 닫은 뒤 다시 열어 주세요.",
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
    [close, offset, onSaved, path, sourceMap],
  );

  // Esc는 닫기만 한다. 쓴 글은 남겨 두고 「이어 쓰기·버리기」로 알린다.
  const cancel = () => {
    const s = sessionRef.current;
    if (!s || savingRef.current) return;
    const value = areaRef.current?.value ?? s.value;
    putDraft(path, s.draft, value === s.initial ? null : value);
    close();
  };

  // 칸 밖을 누른 뒤의 ⌘S도 저장이다
  useEffect(() => {
    if (!session) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "s") return;
      e.preventDefault();
      void commit();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [session, commit]);

  const undo = useCallback(async () => {
    if (!saved?.can) return;
    try {
      const r = await api.undoEdit(path, saved.undo);
      await onSaved(r.file);
      setSavedAt(new Date());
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

  /** 본문 line줄에 있는 행의 col번째 칸 */
  const cellAt = (line: number, col: number): Target["cell"] => {
    for (const [table, rows] of sourceMap().tables) {
      const row = rows.findIndex((r) => r.line === line);
      if (row >= 0) return { table, row, col };
    }
    return undefined;
  };

  const resume = (d: Draft) => {
    const { target, value } = d;
    const at = placeOf(d, content.body.split("\n"));
    const el = at < 0 ? null : elementAtLine(bodyRef.current!, at + 1);
    const start = at + 1 + offset;
    const cell = target.cell && cellAt(at + 1, target.cell.col);
    const place = !el ? null : target.cell ? cell && cellElement(cell) : topBlock(bodyRef.current!, el);
    if (place) {
      place.scrollIntoView({ block: "center" });
      void open(place, { kind: target.kind, start, end: start + target.old.split("\n").length - 1, cell }, { kept: d });
      return;
    }
    // 고치던 자리를 모른다. 글을 복사해 주되, 버리기를 누를 때까지 지우지는 않는다.
    // 맨 뒤로 보내 다음에 남은 글을 알리게 한다.
    putDraft(path, d, value);
    setDrafts(loadDrafts(path));
    const tell = (text: string) => setSaved({ undo: "", text, can: false });
    void navigator.clipboard?.writeText(value).then(
      () => tell("고치던 자리를 찾지 못해, 쓰던 글을 복사했습니다. 버리기를 누를 때까지 글은 남아 있습니다"),
      () => tell("고치던 자리를 찾지 못했습니다. 글은 남겨 두었습니다"),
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
    <div className="edit-foot">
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
    </div>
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
                if (!theirs) setError(null);
                setTyped(e.currentTarget.value !== session.initial);
                putDraft(path, session.draft, e.currentTarget.value);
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
                } else if (e.key === "Enter" && !e.shiftKey && /^(UL|OL)$/.test(session.el.tagName)) {
                  const a = e.currentTarget;
                  const at = a.selectionStart;
                  const from = a.value.lastIndexOf("\n", at - 1) + 1;
                  const bullet = nextBullet(a.value.slice(from, at));
                  if (bullet == null || at !== a.selectionEnd) return;
                  e.preventDefault();
                  if (bullet) insertText(a, at, at, `\n${bullet}`);
                  else insertText(a, from, at, "");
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
      {left && !saved && !draft && !session && (
        <div className="edit-toast" role="status">
          <span className="edit-toast-text">「{left.split("/").pop()}」에 저장하지 않은 글이 있습니다</span>
          <button type="button" className="edit-save" onClick={() => onOpen?.(left)}>그 문서 열기</button>
          <button type="button" className="edit-quiet" onClick={() => { dismissed.add(left); setLeft(null); }}>나중에</button>
        </div>
      )}
      {(saved || (draft && !session)) && (
        <div className="edit-toast" role="status">
          {saved ? (
            <>
              {saved.text}
              {saved.can && <button type="button" onClick={() => void undo()}>되돌리기</button>}
            </>
          ) : (
            <>
              <span className="edit-toast-text">
                저장하지 않은 글: 「{excerpt(draft!.value)}」{drafts.length > 1 && ` 외 ${drafts.length - 1}건`}
              </span>
              <button type="button" className="edit-save" onClick={() => resume(draft!)}>이어 쓰기</button>
              <button type="button" className="edit-quiet" onClick={() => { putDraft(path, draft!, null); setDrafts(loadDrafts(path)); }}>버리기</button>
            </>
          )}
        </div>
      )}
    </>
  );
}
