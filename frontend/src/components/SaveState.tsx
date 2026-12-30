// 이 문서가 저장됐는지. 알림은 곧 사라지므로, 굴려도 보이는 문서 위 단추 줄에 남겨 둔다.
import { useEffect, useState } from "react";

const SAVE_EVENT = "mdedit:save-state";

export interface SaveStateDetail {
  path: string;
  /** 저장하지 않은 글이 있다 */
  dirty: boolean;
  /** 방금 저장한 시각 */
  at?: Date;
}

export function tellSaveState(detail: SaveStateDetail) {
  window.dispatchEvent(new CustomEvent<SaveStateDetail>(SAVE_EVENT, { detail }));
}

export function SaveState({ path }: { path: string }) {
  const [dirty, setDirty] = useState(false);
  const [at, setAt] = useState<Date | null>(null);
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<SaveStateDetail>).detail;
      if (d.path !== path) return;
      setDirty(d.dirty);
      if (d.at) setAt(d.at);
    };
    window.addEventListener(SAVE_EVENT, on);
    return () => window.removeEventListener(SAVE_EVENT, on);
  }, [path]);
  if (!dirty && !at) return null;
  const clock = at && `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
  return <span className={`save-state ${dirty ? "dirty" : ""}`}>{dirty ? "저장 안 됨" : `${clock} 저장됨`}</span>;
}
