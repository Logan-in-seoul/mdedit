import type { Code, Paragraph, Root } from "mdast";

/**
 * 본문에 남은 앞머리를 글로 보인다.
 *
 * 서버는 읽은 앞머리를 떼고 본문을 준다. 그래도 남아 있으면 깨져서 못 읽은 것이다.
 * 그대로 두면 화면에서 사라져, 왜 깨졌는지도 모르고 고칠 수도 없다.
 */
export function remarkShowBrokenFrontmatter() {
  return (tree: Root) => {
    const at = tree.children.findIndex((n) => n.type === "yaml");
    if (at < 0) return;
    const node = tree.children[at] as { value: string; position?: Code["position"] };
    // 안내에는 줄 번호가 없어 눌러도 고치기가 열리지 않는다
    const note: Paragraph = {
      type: "paragraph",
      children: [
        {
          type: "strong",
          children: [{ type: "text", value: "앞머리를 읽지 못해 글로 보입니다. 아래 글을 두 번 눌러 고칠 수 있습니다." }],
        },
      ],
    };
    // 언어를 적으면 색을 입히면서 줄 번호가 사라져 고칠 수 없다
    const shown: Code = { type: "code", value: `---\n${node.value}\n---`, position: node.position };
    tree.children.splice(at, 1, note, shown);
  };
}
