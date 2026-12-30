// 본문 우상단 보기 설정 (줄 너비·글자 크기·읽기 모드). 스타일은 global.css `.reader-controls`.
// 읽기 모드에서는 ReadingToolbar가 같은 일을 맡으므로 숨는다.
import { FIND_EVENT } from "./FindBar";
import { SaveState } from "./SaveState";
import { StarButton } from "./StarButton";
import { Measure } from "../lib/useMeasure";
import { ReadingMode } from "../lib/useReadingMode";

const SCALE_STEP = 0.1;

interface Props {
  mode: ReadingMode;
  measure: Measure;
  /** 열어 둔 문서 */
  path: string;
}

export function ReaderControls({ mode, measure, path }: Props) {
  if (mode.reading) return null;
  const percent = Math.round(mode.scale * 100);
  return (
    <div className="reader-controls-anchor">
      <div className="reader-controls" role="toolbar" aria-label="보기 설정">
        <SaveState key={`save-${path}`} path={path} />
        {/* 밖에서 연 문서는 색인에 없어 별표를 걸 수 없다 */}
        {!path.startsWith("ext://") && <StarButton key={path} path={path} />}
        <button onClick={() => window.dispatchEvent(new Event(FIND_EVENT))} title="이 문서에서 찾기 (Ctrl/Cmd + F)">
          찾기
        </button>
        <button onClick={measure.cycle} title="줄 너비 바꾸기 (자동·좁게·보통·넓게·전체)">
          폭 {measure.label}
        </button>
        <button onClick={() => mode.bumpScale(-SCALE_STEP)} title="글자 작게">
          A−
        </button>
        {percent !== 100 && (
          <button onClick={mode.resetScale} title="글자 크기 초기화">
            {percent}%
          </button>
        )}
        <button onClick={() => mode.bumpScale(SCALE_STEP)} title="글자 크게">
          A+
        </button>
        <button onClick={mode.toggle} title="읽기 모드 (Ctrl/Cmd + .)">
          읽기
        </button>
      </div>
    </div>
  );
}
