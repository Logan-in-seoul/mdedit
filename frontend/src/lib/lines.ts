/**
 * 본문 줄 번호로 그 줄이 든 가장 안쪽 요소를 찾는다.
 * 줄 표시(data-line)는 요소가 시작하는 줄이라, 찾는 줄보다 늦지 않은 것 가운데 가장 늦은 것이 그 줄을 담는다.
 */
export function elementAtLine(container: HTMLElement, line: number): HTMLElement | null {
  let best: HTMLElement | null = null;
  let bestLine = -1;
  container.querySelectorAll<HTMLElement>("[data-line]").forEach((el) => {
    if (el.closest(".embed-block")) return; // 끼워 넣은 다른 문서의 줄 번호다
    const n = Number(el.getAttribute("data-line"));
    if (n > line || n < bestLine) return;
    // 같은 줄이면 바깥 블록을 남긴다. 굵은 글자 하나만 칠해지지 않게 한다.
    if (n === bestLine && best?.contains(el)) return;
    best = el;
    bestLine = n;
  });
  return best;
}
