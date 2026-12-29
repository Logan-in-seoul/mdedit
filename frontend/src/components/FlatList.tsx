import { MouseEvent, useEffect, useMemo, useRef, useState } from "react";
import { api, FileEntry, SearchHit } from "../lib/api";
import { TAG_SEARCH_EVENT, TagSearchDetail } from "./TagChip";
import { STAR_EVENT, type StarDetail } from "./StarButton";
import { WIKI_OPEN_EVENT, WikiOpenDetail } from "./WikiLink";

interface Props {
  onSelect: (virtualPath: string, line?: number, query?: string) => void;
  selected: string | null;
}

type Mode = "flat" | "search" | "wiki-suggest";

function formatRelative(mtime: number): string {
  const now = Date.now() / 1000;
  const diff = now - mtime;
  if (diff < 60) return "방금";
  if (diff < 3600) return `${Math.floor(diff / 60)}분 전`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}시간 전`;
  if (diff < 86400 * 7) return `${Math.floor(diff / 86400)}일 전`;
  const d = new Date(mtime * 1000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function SnippetText({
  snippet,
  start,
  end,
}: {
  snippet: string;
  start: number;
  end: number;
}) {
  const before = snippet.slice(0, start);
  const match = snippet.slice(start, end);
  const after = snippet.slice(end);
  return (
    <span className="search-snippet">
      {before}
      <mark>{match}</mark>
      {after}
    </span>
  );
}

export function FlatList({ onSelect, selected }: Props) {
  const [files, setFiles] = useState<FileEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [searchHits, setSearchHits] = useState<SearchHit[] | null>(null);
  const [mode, setMode] = useState<Mode>("flat");
  const [searching, setSearching] = useState(false);
  const [regexMode, setRegexMode] = useState(false);
  const [regexError, setRegexError] = useState(false);
  const [truncated, setTruncated] = useState(false);
  // wiki-suggest: [[ 입력 후 파일명 필터
  const [wikiQuery, setWikiQuery] = useState("");
  // 별표 경로 목록 (최근 별표 순 — 고정 섹션 순서)
  const [starredPaths, setStarredPaths] = useState<string[]>([]);
  // 별표 파일 메타데이터 — 최근 목록(files) 밖의 오래된 별표도 고정 섹션에 그린다
  const [starredFiles, setStarredFiles] = useState<FileEntry[]>([]);
  // 날짜가 지나 저절로 빠진 별표 (최근 30일). 별을 누르면 되돌아온다.
  const [expiredFiles, setExpiredFiles] = useState<FileEntry[]>([]);
  // 자료함: frontmatter type, 없으면 이름 규칙(backend/app/libtype.py)으로 고른 대본·조사·학습. 중간 작업 .md 와 가른다.
  const [libraryFiles, setLibraryFiles] = useState<FileEntry[] | null>(null);
  const [view, setView] = useState<"library" | "all">(() => {
    try {
      return localStorage.getItem("mdedit.listView") === "all" ? "all" : "library";
    } catch {
      return "library";
    }
  });
  const inputRef = useRef<HTMLInputElement>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let last = 0;
    const load = (initial: boolean) => {
      last = Date.now();
      api
        .filesFlat(1000)
        .then(setFiles)
        // 다시 불러오다 실패하면 보던 목록을 그대로 둔다
        .catch((e) => initial && setError(String(e)));
      api
        .filesLibrary()
        .then(setLibraryFiles)
        .catch(() => setLibraryFiles((prev) => prev ?? []));
      api
        .starred()
        .then((r) => {
          setStarredPaths(r.paths);
          setStarredFiles(r.files ?? []);
          setExpiredFiles(r.expired ?? []);
        })
        .catch(() => {});
    };
    load(true);
    // 창으로 돌아오면 목록을 다시 받는다. 그 사이 새로 생긴 파일이 새로고침 없이 보인다.
    const onFocus = () => {
      if (!document.hidden && Date.now() - last > 10_000) load(false);
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, []);

  // "/" 로 검색창에 바로 들어간다 (다른 입력 중이 아닐 때)
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      const tag = el?.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select" || el?.isContentEditable) return;
      e.preventDefault();
      inputRef.current?.focus();
      inputRef.current?.select();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  const toggleStar = (path: string, e: MouseEvent) => {
    e.stopPropagation();
    const isStarred = starredPaths.includes(path);
    window.dispatchEvent(new CustomEvent(STAR_EVENT, { detail: { path, on: !isStarred, from: "list" } }));
    // 낙관적 갱신, 실패 시 서버 상태로 복원
    setStarredPaths((prev) =>
      isStarred ? prev.filter((p) => p !== path) : [path, ...prev],
    );
    // 사람이 누른 별표에는 마지막 날이 없다
    setStarredFiles((prev) => prev.map((f) => (f.path === path ? { ...f, until: null } : f)));
    // 직접 뗀 별표는 저절로 빠진 목록에 두지 않는다
    if (isStarred) setExpiredFiles((prev) => prev.filter((f) => f.path !== path));
    (isStarred ? api.unstar(path) : api.star(path)).catch(() => {
      api
        .starred()
        .then((r) => {
          setStarredPaths(r.paths);
          setStarredFiles(r.files ?? []);
          setExpiredFiles(r.expired ?? []);
        })
        .catch(() => {});
    });
  };

  // 문서 위 별표 단추로 바꾼 것을 목록에도 바로 보인다
  useEffect(() => {
    const onStar = (e: Event) => {
      if ((e as CustomEvent<StarDetail>).detail.from === "list") return;
      api
        .starred()
        .then((r) => {
          setStarredPaths(r.paths);
          setStarredFiles(r.files ?? []);
          setExpiredFiles(r.expired ?? []);
        })
        .catch(() => {});
    };
    window.addEventListener(STAR_EVENT, onStar);
    return () => window.removeEventListener(STAR_EVENT, onStar);
  }, []);

  // tag: 검색 이벤트 수신 (TagChip 클릭)
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<TagSearchDetail>).detail;
      const q = `tag:${detail.tag}`;
      setFilter(q);
      if (inputRef.current) {
        inputRef.current.focus();
      }
    };
    window.addEventListener(TAG_SEARCH_EVENT, handler);
    return () => window.removeEventListener(TAG_SEARCH_EVENT, handler);
  }, []);

  // wiki-link 클릭: 경로가 resolve된 경우 바로 열고, 없으면 검색창에 파일명 입력
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<WikiOpenDetail>).detail;
      if (detail.path) {
        // 이미 resolve된 경우 바로 선택
        onSelect(detail.path);
      } else {
        // 못 찾은 경우: 검색창에 타이틀 입력해 사용자가 직접 선택
        setFilter(detail.title);
        if (inputRef.current) inputRef.current.focus();
      }
    };
    window.addEventListener(WIKI_OPEN_EVENT, handler);
    return () => window.removeEventListener(WIKI_OPEN_EVENT, handler);
  }, [onSelect]);

  // [[ 입력 감지: wiki-suggest 모드 전환
  useEffect(() => {
    const q = filter;
    const wikiIdx = q.lastIndexOf("[[");
    if (wikiIdx !== -1) {
      const after = q.slice(wikiIdx + 2);
      // ]] 가 없으면 wiki-suggest 모드
      if (!after.includes("]]")) {
        setMode("wiki-suggest");
        setWikiQuery(after.toLowerCase());
        return;
      }
    }
    // wiki-suggest 모드가 아닌 경우 기존 로직으로 넘어감
    if (mode === "wiki-suggest") {
      setMode("flat");
      setWikiQuery("");
    }
  }, [filter]); // eslint-disable-line react-hooks/exhaustive-deps

  // 검색 쿼리 변경 시 처리
  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    const q = filter.trim();

    // [[ 모드는 별도 처리
    if (q.includes("[[") && !q.includes("]]")) return;

    if (q.length < 2) {
      setMode("flat");
      setSearchHits(null);
      setTruncated(false);
      return;
    }

    setMode("search");
    setSearching(true);
    setRegexError(false);

    debounceRef.current = setTimeout(async () => {
      try {
        // 연산자를 파싱해 API 파라미터로 분리한다
        // tag:, path:, type: 각각 첫 번째만 추출하고 나머지는 텍스트로 넘긴다
        let tagParam: string | undefined;
        let pathParam: string | undefined;
        let typeParam: string | undefined;
        const restTokens: string[] = [];

        for (const tok of q.split(/\s+/).filter(Boolean)) {
          const low = tok.toLowerCase();
          if (low.startsWith("tag:") && tok.length > 4 && !tagParam) {
            tagParam = tok.slice(4);
          } else if (low.startsWith("path:") && tok.length > 5 && !pathParam) {
            pathParam = tok.slice(5);
          } else if (low.startsWith("type:") && tok.length > 5 && !typeParam) {
            typeParam = tok.slice(5);
          } else {
            restTokens.push(tok);
          }
        }

        // 정규식 모드: 쿼리 전체가 패턴이므로 연산자를 해석하지 않는다
        const res = regexMode
          ? await api.search(q, undefined, 200, undefined, undefined, true)
          : await api.search(restTokens.join(" "), tagParam, 200, pathParam, typeParam);
        // 랭킹(제목/파일명/경로 매치 + 최근성 부스트)은 백엔드 점수 모델이 담당한다.
        setSearchHits(res.hits);
        setTruncated(res.truncated);
      } catch {
        setSearchHits([]);
        setTruncated(false);
        if (regexMode) setRegexError(true);
      } finally {
        setSearching(false);
      }
    }, 250);

    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [filter, regexMode]);

  // 자료함이 비어 있으면 전체를 보여 준다. 표시한 파일이 하나도 없을 때 빈 목록으로 막지 않는다.
  const libraryActive = view === "library" && (libraryFiles?.length ?? 0) > 0;
  const baseFiles = libraryActive ? libraryFiles : files;

  const switchView = (v: "library" | "all") => {
    setView(v);
    try {
      localStorage.setItem("mdedit.listView", v);
    } catch {
      /* 저장이 막혀도 보기 전환은 된다 */
    }
  };

  const filteredFiles = useMemo(() => {
    if (!baseFiles) return [];
    const q = filter.trim().toLowerCase();
    if (!q || q.length < 2) return baseFiles;
    // 파일명 필터 (flat 모드에서만 사용)
    return baseFiles.filter(
      (f) =>
        f.name.toLowerCase().includes(q) || f.path.toLowerCase().includes(q),
    );
  }, [baseFiles, filter]);

  const starredSet = useMemo(() => new Set(starredPaths), [starredPaths]);

  // 고정 섹션: 별표 순서 유지. 최근 목록(files) 우선, 밖이면 starredFiles 메타데이터로 그린다.
  const pinnedFiles = useMemo(() => {
    if (!baseFiles) return [];
    const byPath = new Map(baseFiles.map((f) => [f.path, f]));
    const starredByPath = new Map([...expiredFiles, ...starredFiles].map((f) => [f.path, f]));
    return starredPaths
      .map((p) => {
        const base = byPath.get(p) ?? starredByPath.get(p);
        return base && { ...base, until: starredByPath.get(p)?.until };
      })
      .filter((f): f is NonNullable<typeof f> => f != null);
  }, [baseFiles, starredPaths, starredFiles, expiredFiles]);

  const droppedFiles = useMemo(
    () => expiredFiles.filter((f) => !starredSet.has(f.path)),
    [expiredFiles, starredSet],
  );

  // wiki-suggest 모드: [[ 이후 입력으로 파일 필터링
  const wikiSuggestFiles = useMemo(() => {
    if (!files || mode !== "wiki-suggest") return [];
    if (!wikiQuery) return files.slice(0, 20);
    return files
      .filter(
        (f) =>
          f.name.toLowerCase().includes(wikiQuery) ||
          f.path.toLowerCase().includes(wikiQuery),
      )
      .slice(0, 20);
  }, [files, wikiQuery, mode]);

  if (error) return <div className="placeholder">로드 실패: {error}</div>;
  // 자료함이 먼저 오면 전체 목록(홈 전체를 훑어 느리다)을 기다리지 않고 그린다
  if (!baseFiles) return <div className="placeholder">로딩 중…</div>;

  const renderFileRow = (f: FileEntry, pinned: boolean) => {
    const isStarred = starredSet.has(f.path);
    return (
      <div
        key={`${pinned ? "pin:" : ""}${f.path}`}
        className={`flatlist-row ${f.path === selected ? "selected" : ""}`}
        onClick={() => {
          api.usage(f.path, pinned ? "pinned" : libraryActive ? "library" : "all");
          onSelect(f.path);
        }}
        title={f.path}
      >
        <div className="flatlist-name">
          {f.type && <span className="flatlist-type">{f.type}</span>}
          {f.title || f.name}
        </div>
        <div className="flatlist-meta">
          <span
            className="flatlist-time"
            title={pinned && f.until ? "표시한 날짜가 지나면 고정에서 빠집니다. 별을 껐다 켜면 계속 남습니다" : undefined}
          >
            {formatRelative(f.mtime)}
            {pinned && f.until ? ` · ${f.until.slice(5).replace("-", "/")}까지` : ""}
          </span>
          <span className="flatlist-path">
            {f.path.replace(/^[^:]+:\/\//, "").replace(/\/[^/]*$/, "")}
          </span>
        </div>
        <button
          className={`star-btn ${isStarred ? "starred" : ""}`}
          onClick={(e) => toggleStar(f.path, e)}
          title={isStarred ? "별표 해제" : "별표 — 최상단 고정"}
          aria-label={isStarred ? "별표 해제" : "별표"}
        >
          {isStarred ? "★" : "☆"}
        </button>
      </div>
    );
  };

  const placeholder =
    baseFiles.length > 0
      ? "파일·본문 검색  ( / )"
      : "파일 없음";

  return (
    <div className="flatlist">
      <div className="flatlist-view-toggle" role="tablist">
        <button
          role="tab"
          aria-selected={view === "library"}
          className={view === "library" ? "active" : ""}
          onClick={() => switchView("library")}
          title="작전서, 대본, 조사, 학습. frontmatter 의 type: 이 먼저이고, 없으면 파일 이름으로 고릅니다"
        >
          자료함{libraryFiles ? ` ${libraryFiles.length}` : ""}
        </button>
        <button
          role="tab"
          aria-selected={view === "all"}
          className={view === "all" ? "active" : ""}
          onClick={() => switchView("all")}
          title="최근 수정한 .md 전체"
        >
          전체
        </button>
      </div>
      {view === "library" && libraryFiles && libraryFiles.length === 0 && (
        <div className="flatlist-hint">자료함이 비어 있어 전체를 보여 줍니다. 파일 맨 위에 type: 대본 을 넣으면 여기로 옵니다.</div>
      )}
      <div className="flatlist-filter-row">
      <input
        ref={inputRef}
        type="text"
        className="flatlist-filter"
        placeholder={placeholder}
        title={`${baseFiles.length}개 파일. tag: path: type: 로 좁힐 수 있습니다. Esc로 지웁니다.`}
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            setFilter("");
            e.currentTarget.blur();
            return;
          }
          if (e.ctrlKey && e.key === "Enter") {
            e.preventDefault();
            // Ctrl+Enter: copy [[filename]] of selected or first visible file
            let targetPath: string | undefined;
            if (selected) {
              targetPath = selected;
            } else if (mode === "flat" && filteredFiles.length > 0) {
              targetPath = filteredFiles[0].path;
            } else if (mode === "search" && searchHits && searchHits.length > 0) {
              targetPath = searchHits[0].path;
            }
            if (targetPath) {
              const entry = files?.find((f) => f.path === targetPath);
              const name = entry?.name ?? targetPath.split("/").pop() ?? targetPath;
              const stem = name.endsWith(".md") ? name.slice(0, -3) : name;
              navigator.clipboard.writeText(`[[${stem}]]`).catch(() => {});
            }
          }
        }}
      />
      <button
        type="button"
        className={`regex-toggle ${regexMode ? "on" : ""}`}
        onClick={() => setRegexMode((v) => !v)}
        aria-pressed={regexMode}
        title="정규식 검색 (대소문자 무시, 위험한 패턴은 거부됩니다)"
      >
        .*
      </button>
      </div>
      {regexError && (
        <div className="flatlist-status">정규식을 사용할 수 없습니다 (잘못되었거나 지원하지 않는 패턴)</div>
      )}
      {searching && <div className="flatlist-status">검색 중…</div>}
      {mode === "search" && truncated && !searching && (
        <div className="flatlist-status">결과가 많아 일부만 보입니다. 검색어를 더 구체적으로 적어 보세요.</div>
      )}
      {mode === "wiki-suggest" ? (
        <div className="flatlist-items wiki-suggest-list">
          <div className="flatlist-status wiki-suggest-hint">
            [[링크 삽입 — 파일 선택
          </div>
          {wikiSuggestFiles.length === 0 && (
            <div className="placeholder">파일 없음</div>
          )}
          {wikiSuggestFiles.map((f) => (
            <div
              key={f.path}
              className="flatlist-row"
              onClick={() => {
                // [[ 이후 텍스트를 선택한 파일명 stem으로 교체
                const wikiIdx = filter.lastIndexOf("[[");
                const stem = f.name.endsWith(".md") ? f.name.slice(0, -3) : f.name;
                setFilter(filter.slice(0, wikiIdx) + `[[${stem}]]`);
                setMode("flat");
                setWikiQuery("");
                onSelect(f.path);
              }}
              title={f.path}
            >
              <div className="flatlist-name">{f.name}</div>
              <div className="flatlist-meta">
                <span className="flatlist-path">
                  {f.path.replace(/^[^:]+:\/\//, "").replace(/\/[^/]*$/, "")}
                </span>
              </div>
            </div>
          ))}
        </div>
      ) : mode === "search" && searchHits !== null ? (
        <div className="flatlist-items">
          {searchHits.length === 0 && !searching && (
            <div className="placeholder">결과 없음</div>
          )}
          {searchHits.map((hit, i) => (
            <div
              key={`${hit.path}:${hit.line}:${i}`}
              className={`flatlist-row ${hit.path === selected ? "selected" : ""}`}
              onClick={() => {
                api.usage(hit.path, "search");
                // 찾던 말을 넘겨 문서 안에서도 표시한다. 조건(tag: 등)과 정규식은 본문에 그대로 나오지 않는다.
                const words = regexMode ? "" : filter.split(/\s+/).filter((t) => !/^(tag|path|type):/i.test(t)).join(" ").trim();
                onSelect(hit.path, hit.line, words || undefined);
              }}
              title={hit.path}
            >
              <div className="flatlist-name">{hit.name}</div>
              <SnippetText
                snippet={hit.snippet}
                start={hit.match_start}
                end={hit.match_end}
              />
              <div className="flatlist-meta">
                <span className="flatlist-path">
                  {hit.path.replace(/^[^:]+:\/\//, "").replace(/\/[^/]*$/, "")}
                </span>
                <span className="flatlist-time">L{hit.line}</span>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="flatlist-items">
          {/* 고정 섹션: 필터 없을 때만. 필터/검색 중엔 결과를 가리지 않는다. */}
          {!filter.trim() && (pinnedFiles.length > 0 || droppedFiles.length > 0) && (
            <>
              {pinnedFiles.length > 0 && <div className="flatlist-section-label">★ 고정</div>}
              {pinnedFiles.map((f) => renderFileRow(f, true))}
              {droppedFiles.length > 0 && (
                <details className="flatlist-dropped">
                  <summary
                    className="flatlist-section-label"
                    title="날짜가 지나 고정에서 빠진 문서입니다. 별을 누르면 되돌아옵니다"
                  >
                    날짜가 지나 빠진 별표 {droppedFiles.length}
                  </summary>
                  {droppedFiles.map((f) => renderFileRow(f, false))}
                </details>
              )}
              <div className="flatlist-section-label">{libraryActive ? "자료함" : "전체"}</div>
            </>
          )}
          {filteredFiles
            .filter((f) => filter.trim() !== "" || !starredSet.has(f.path))
            .map((f) => renderFileRow(f, false))}
        </div>
      )}
    </div>
  );
}
