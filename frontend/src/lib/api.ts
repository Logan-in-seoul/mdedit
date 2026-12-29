export interface FileNode {
  name: string;
  path: string;
  kind: "file" | "dir";
  children?: FileNode[];
}

export interface FileContent {
  path: string;
  title: string | null;
  frontmatter: Record<string, unknown> | null;
  body: string;
  mtime: number;
  size: number;
  reading?: { words: number; characters: number; minutes: number } | null;
  /** 본문 첫 줄 앞에 있는 원본 줄 수. 검색 결과의 줄 번호는 원본 기준이다. */
  body_offset?: number;
}

export interface FileEntry {
  path: string;
  name: string;
  mtime: number;
  size: number;
  title: string | null;
  type?: string | null;
  /** 스크립트가 건 별표가 남는 마지막 날 (YYYY-MM-DD). 사람이 건 별표는 없다. */
  until?: string | null;
}

export interface ConfigResponse {
  roots: { name: string }[];
  server: { host: string; port: number };
}

export interface SearchHit {
  path: string;
  name: string;
  line: number;
  snippet: string;
  match_start: number;
  match_end: number;
}

export interface SearchResponse {
  query: string;
  total: number;
  truncated: boolean;
  hits: SearchHit[];
}

export interface TagEntry {
  tag: string;
  count: number;
}

export interface GraphNode {
  id: string;
  label: string;
  isCurrent: boolean;
}

export interface GraphEdge {
  source: string;
  target: string;
}

export interface GraphResponse {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export interface EmbedResponse {
  path: string;
  title: string | null;
  body: string;
}

export interface BlockResponse {
  path: string;
  block_id: string;
  content: string;
}

async function json<T>(url: string, method = "GET"): Promise<T> {
  const res = await fetch(url, { method });
  if (!res.ok) {
    throw new Error(`${url} returned ${res.status}`);
  }
  return (await res.json()) as T;
}

/** 서버가 준 까닭을 그대로 보여 줄 수 있는 오류 */
export class ApiError extends Error {
  constructor(public status: number, public detail: string, public conflict: Conflict | null = null) {
    super(detail);
  }
}

/** 저장이 거절됐을 때의 지금 파일. start·end는 고치던 자리에 지금 있는 줄이고, 모르면 없다. */
export interface Conflict {
  message: string;
  source?: string;
  start?: number;
  end?: number;
}

async function send<T>(method: string, url: string, body: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const detail = await res.json().then((d) => d?.detail, () => null);
    const text = typeof detail === "string" ? detail : detail?.message;
    throw new ApiError(
      res.status,
      typeof text === "string" ? text : `저장하지 못했습니다 (${res.status})`,
      typeof detail?.message === "string" ? detail : null,
    );
  }
  return (await res.json()) as T;
}

export interface EditResponse {
  file: FileContent;
  undo: string;
}

export const api = {
  /** 앞머리까지 든 원본. 고칠 줄을 여기서 떼어 쓴다. */
  source: (virtualPath: string) =>
    json<{ text: string }>(`/api/file/source?path=${encodeURIComponent(virtualPath)}`),
  saveBlock: (edit: { path: string; start: number; end: number; base: string; new: string }) =>
    send<EditResponse>("PUT", "/api/file/block", edit),
  undoEdit: (path: string, token: string) =>
    send<EditResponse>("POST", "/api/file/undo", { path, token }),
  health: () => json<{ status: string }>("/api/health"),
  config: () => json<ConfigResponse>("/api/config"),
  tree: () => json<FileNode[]>("/api/tree"),
  file: async (virtualPath: string) => {
    const res = await json<FileContent>(
      `/api/file?path=${encodeURIComponent(virtualPath)}`,
    );
    // notify listeners (GraphPanel) which note is now open
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("mdedit:note-opened", { detail: { path: virtualPath } }),
      );
    }
    return res;
  },
  // 위키링크 호버 프리뷰용 — "note-opened" 이벤트를 발생시키지 않는다
  peek: (virtualPath: string) =>
    json<FileContent>(`/api/file?path=${encodeURIComponent(virtualPath)}`),
  // 열린 문서의 자동 갱신 확인용. 본문을 받지 않는다.
  mtime: (virtualPath: string) =>
    json<{ mtime: number }>(`/api/file/mtime?path=${encodeURIComponent(virtualPath)}`),
  filesFlat: (limit = 500) =>
    json<FileEntry[]>(`/api/files/flat?limit=${limit}`),
  filesLibrary: (types = "작전서,대본,조사,학습") =>
    json<FileEntry[]>(`/api/files/library?types=${encodeURIComponent(types)}`),
  backlinks: (virtualPath: string, limit = 200) =>
    json<FileEntry[]>(
      `/api/backlinks?path=${encodeURIComponent(virtualPath)}&limit=${limit}`,
    ),
  search: (
    q: string,
    tag?: string,
    limit = 200,
    path?: string,
    type?: string,
    regex = false,
  ) => {
    const params = new URLSearchParams({ q, limit: String(limit) });
    if (tag) params.set("tag", tag);
    if (path) params.set("path", path);
    if (type) params.set("type", type);
    if (regex) params.set("regex", "true");
    return json<SearchResponse>(`/api/search?${params}`);
  },
  tags: (limit = 500) =>
    json<TagEntry[]>(`/api/tags?limit=${limit}`),
  activity: (days = 14) =>
    json<{
      days: number;
      entries: {
        path: string;
        name: string;
        title: string | null;
        mtime: number;
        created_same_day: boolean;
      }[];
    }>(`/api/activity?days=${days}`),
  updateCheck: () =>
    json<{
      current: string;
      latest: string | null;
      update_available: boolean;
      url: string;
    }>("/api/update-check"),
  starred: () =>
    json<{ paths: string[]; files?: FileEntry[]; expired?: FileEntry[] }>("/api/starred"),
  star: (virtualPath: string) =>
    json<{ ok: boolean }>(
      `/api/starred?path=${encodeURIComponent(virtualPath)}`,
      "PUT",
    ),
  unstar: (virtualPath: string) =>
    json<{ ok: boolean }>(
      `/api/starred?path=${encodeURIComponent(virtualPath)}`,
      "DELETE",
    ),
  /** 어디를 눌러 열었는지 남긴다. 실패해도 열람에는 영향이 없다. */
  usage: (virtualPath: string, src: "pinned" | "library" | "all" | "search" | "switcher") =>
    void fetch(`/api/usage?path=${encodeURIComponent(virtualPath)}&src=${src}`, {
      method: "POST",
    })?.catch(() => {}),
  graph: (virtualPath: string, depth = 1) =>
    json<GraphResponse>(
      `/api/graph?path=${encodeURIComponent(virtualPath)}&depth=${depth}`,
    ),
  embed: (virtualPath: string) =>
    json<EmbedResponse>(`/api/embed?path=${encodeURIComponent(virtualPath)}`),
  block: (virtualPath: string, blockId: string) =>
    json<BlockResponse>(
      `/api/block?path=${encodeURIComponent(virtualPath)}&block_id=${encodeURIComponent(blockId)}`,
    ),
};

// side-effect: mount panels as second React roots — dynamic to keep main chunk lean.
// BacklinksPanel은 v0.8에서 제거 — 우측은 개요(OutlineSidebar)가 기본.
void import("../components/GraphPanel");
