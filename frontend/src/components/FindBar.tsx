// 문서 안 찾기 (Ctrl/Cmd + F). 맥 앱 창에는 브라우저 찾기가 없어 직접 둔다.
import { RefObject, useCallback, useEffect, useRef, useState } from "react";
import { findRanges, findRangesLoose, paint } from "../lib/find";
import { revealFolded } from "../lib/fold";

export const FIND_EVENT = "mdedit:find";

export interface FindSeed {
  query: string;
  /** 이 요소부터 찾는다. 목록 검색에서 넘어온 자리다. */
  from?: HTMLElement | null;
  seq: number;
}

interface Props {
  bodyRef: RefObject<HTMLDivElement | null>;
  /** 본문이 다시 그려지면 바뀐다 */
  rendered: unknown;
  seed: FindSeed | null;
}

export function FindBar({ bodyRef, rendered, seed }: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [ranges, setRanges] = useState<Range[]>([]);
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const indexRef = useRef(0);
  indexRef.current = index;

  const show = useCallback(
    (list: Range[], i: number, move = true) => {
      setRanges(list);
      setIndex(i);
      paint(list, list[i] ?? null);
      const el = list[i]?.startContainer.parentElement;
      if (!move || !el || !bodyRef.current) return;
      revealFolded(bodyRef.current, el);
      const r = list[i].getBoundingClientRect?.();
      if (!r || r.top < 80 || r.bottom > window.innerHeight - 60) el.scrollIntoView({ block: "center" });
    },
    [bodyRef],
  );

  /** 지금 화면에서 가장 가까운 다음 자리부터 센다 */
  const search = useCallback(
    (q: string) => {
      setQuery(q);
      const list = bodyRef.current ? findRanges(bodyRef.current, q) : [];
      const near = list.findIndex((r) => (r.getBoundingClientRect?.().top ?? 0) >= 0);
      show(list, Math.max(0, near));
    },
    [bodyRef, show],
  );

  const close = useCallback(() => {
    setOpen(false);
    setRanges([]);
    paint([], null);
  }, []);

  const step = useCallback(
    (d: 1 | -1) => {
      if (ranges.length === 0) return;
      show(ranges, (indexRef.current + d + ranges.length) % ranges.length);
    },
    [ranges, show],
  );

  useEffect(() => {
    const start = () => {
      const picked = window.getSelection()?.toString().trim() ?? "";
      setOpen(true);
      requestAnimationFrame(() => {
        inputRef.current?.focus();
        if (picked && !picked.includes("\n")) search(picked);
        requestAnimationFrame(() => inputRef.current?.select());
      });
    };
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === "f" && !e.shiftKey) {
        // 찾기 칸에서 한 번 더 누르면 브라우저 찾기에 넘긴다
        if (document.activeElement === inputRef.current && inputRef.current) return;
        e.preventDefault();
        start();
      } else if (k === "g" && open) {
        e.preventDefault();
        step(e.shiftKey ? -1 : 1);
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener(FIND_EVENT, start);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener(FIND_EVENT, start);
    };
  }, [open, search, step]);

  // 목록 검색에서 문서를 열면 찾던 말을 이어받는다
  useEffect(() => {
    const body = bodyRef.current;
    if (!seed || !rendered || !body) return;
    const raf = requestAnimationFrame(() => {
      const found = findRangesLoose(body, seed.query);
      if (found.ranges.length === 0) return;
      const from = seed.from;
      const at = from ? found.ranges.findIndex((r) => from.contains(r.startContainer)) : -1;
      setQuery(found.query);
      setOpen(true);
      show(found.ranges, Math.max(0, at), false);
    });
    return () => cancelAnimationFrame(raf);
  }, [seed]); // eslint-disable-line react-hooks/exhaustive-deps

  // 본문이 다시 그려지면 옛 자리를 가리키던 표시를 새로 잡는다. 보던 자리는 옮기지 않는다.
  useEffect(() => {
    if (!open || !query || !bodyRef.current) return;
    const list = findRanges(bodyRef.current, query);
    show(list, Math.min(indexRef.current, Math.max(0, list.length - 1)), false);
  }, [rendered]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => paint([], null), []);

  if (!open) return null;
  return (
    <div className="find-bar" role="search">
      <input
        ref={inputRef}
        type="text"
        value={query}
        placeholder="이 문서에서 찾기"
        aria-label="이 문서에서 찾기"
        onChange={(e) => search(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Enter") {
            e.preventDefault();
            step(e.shiftKey ? -1 : 1);
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            close();
          }
        }}
      />
      <span className="find-count" aria-live="polite">
        {query ? (ranges.length ? `${index + 1}/${ranges.length}` : "없음") : ""}
      </span>
      <button type="button" onClick={() => step(-1)} disabled={!ranges.length} title="이전 (Shift Enter)" aria-label="이전 찾은 곳">↑</button>
      <button type="button" onClick={() => step(1)} disabled={!ranges.length} title="다음 (Enter)" aria-label="다음 찾은 곳">↓</button>
      <button type="button" onClick={close} title="닫기 (Esc)" aria-label="찾기 닫기">×</button>
    </div>
  );
}
