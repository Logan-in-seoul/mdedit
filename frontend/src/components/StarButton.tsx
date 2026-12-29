// 열어 둔 문서에 별표. 검색으로 연 문서는 왼쪽 목록에 줄이 없을 때가 많아 문서 위에도 둔다.
import { useEffect, useState } from "react";
import { api } from "../lib/api";

export const STAR_EVENT = "mdedit:starred";
export interface StarDetail {
  path: string;
  on: boolean;
  from: "list" | "doc";
}

export function StarButton({ path }: { path: string }) {
  const [on, setOn] = useState<boolean | null>(null);

  useEffect(() => {
    let live = true;
    api.starred().then((r) => live && setOn(r.paths.includes(path)), () => {});
    const onStar = (e: Event) => {
      const d = (e as CustomEvent<StarDetail>).detail;
      if (d.path === path && d.from === "list") setOn(d.on);
    };
    window.addEventListener(STAR_EVENT, onStar);
    return () => {
      live = false;
      window.removeEventListener(STAR_EVENT, onStar);
    };
  }, [path]);

  const toggle = async () => {
    const next = !on;
    setOn(next);
    try {
      await (next ? api.star(path) : api.unstar(path));
      window.dispatchEvent(new CustomEvent<StarDetail>(STAR_EVENT, { detail: { path, on: next, from: "doc" } }));
    } catch {
      setOn(!next);
    }
  };

  return (
    <button
      type="button"
      className={`doc-star ${on ? "on" : ""}`}
      onClick={() => void toggle()}
      disabled={on === null}
      aria-pressed={!!on}
      aria-label={on ? "별표 해제" : "별표"}
      title={on ? "별표 해제" : "별표 (목록 맨 위에 고정)"}
    >
      {on ? "★" : "☆"}
    </button>
  );
}
