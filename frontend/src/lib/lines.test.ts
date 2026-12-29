import { describe, expect, it } from "vitest";
import { elementAtLine } from "./lines";
import { revealFolded, setupFolding } from "./fold";

const dom = (html: string) => {
  const d = document.createElement("div");
  d.innerHTML = html;
  return d;
};

describe("elementAtLine", () => {
  it("줄이 시작 줄과 같지 않아도 그 줄을 담은 블록을 준다", () => {
    const c = dom('<p data-line="1">가</p><p data-line="5">나</p><p data-line="12">다</p>');
    expect(elementAtLine(c, 9)?.textContent).toBe("나");
    expect(elementAtLine(c, 12)?.textContent).toBe("다");
  });
  it("목록은 항목까지 들어가고, 같은 줄의 굵은 글자에서 멈추지 않는다", () => {
    const c = dom('<ul data-line="3"><li data-line="3"><b data-line="3">ㄱ</b> 하나</li><li data-line="4"><b data-line="4">ㄴ</b> 둘</li></ul>');
    expect(elementAtLine(c, 4)?.tagName).toBe("LI");
  });
  it("끼워 넣은 문서의 줄 번호는 보지 않는다", () => {
    const c = dom('<p data-line="1">가</p><div class="embed-block"><p data-line="7">남의 글</p></div>');
    expect(elementAtLine(c, 8)?.textContent).toBe("가");
  });
});

describe("revealFolded", () => {
  it("찾은 자리를 덮은 접힘만 편다", () => {
    const c = dom("<h2>가</h2><h3>나</h3><p>찾는 글</p><h2>다</h2><p>다른 글</p>");
    localStorage.setItem("mdedit:fold:t", JSON.stringify(["0:가", "1:나", "2:다"]));
    setupFolding(c, "t");
    const [p, other] = Array.from(c.querySelectorAll("p"));
    expect(p.classList.contains("fold-hidden")).toBe(true);
    revealFolded(c, p);
    expect(p.classList.contains("fold-hidden")).toBe(false);
    expect(other.classList.contains("fold-hidden")).toBe(true);
  });
});
