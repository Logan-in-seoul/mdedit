import { Fragment, jsx, jsxs } from "react/jsx-runtime";
import { useState, useEffect, useRef } from "react";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkFrontmatter from "remark-frontmatter";
import { remarkShowBrokenFrontmatter } from "./frontmatter";
import remarkMath from "remark-math";
import remarkRehype from "remark-rehype";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import rehypeKatex from "rehype-katex";
import rehypeShikiFromHighlighter from "@shikijs/rehype/core";
import { createHighlighterCore } from "shiki/core";
import { type HighlighterGeneric } from "@shikijs/types";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import getWasm from "shiki/wasm";
import rehypeReact from "rehype-react";
import { MermaidBlock } from "../components/MermaidBlock";
import { SvgBlock } from "../components/SvgBlock";
import { rehypeTagChips, TagChip } from "../components/TagChip";
import { rehypeWikiLinks, WikiLink, resolvePath } from "../components/WikiLink";
import { rehypeHighlight, rehypeScrSemantics } from "./scr-plugins";
import { rehypeFigures, rehypeLocalAssets, rehypeNumericColumns, type DocData } from "./figures";
import { rehypeCallouts } from "../components/Callout";
import { EmbedBlock } from "../components/EmbedBlock";
import { BlockRef } from "../components/BlockRef";
import type { Plugin } from "unified";
import type { Root, Element } from "hast";

/**
 * rehype 플러그인: remark-parse가 파싱한 position 정보를 기반으로
 * 블록 레벨 요소에 `data-line="N"` 속성을 부여한다.
 * 검색 결과 라인 점프(D-4)에 사용된다.
 */
const rehypeLineNumbers: Plugin<[], Root> = () => {
  return (tree: Root) => {
    // hast 노드를 순회하며 position이 있는 element에 data-line 추가
    const visit = (node: Root | Element) => {
      if (node.type === "element") {
        const el = node as Element;
        if (el.position?.start?.line != null) {
          el.properties = el.properties ?? {};
          // 이미 하위에서 설정된 경우 덮어쓰지 않는다
          if (!("dataLine" in el.properties)) {
            el.properties["dataLine"] = String(el.position.start.line);
          }
        }
        if (el.children) {
          for (const child of el.children) {
            if (child.type === "element") {
              visit(child as Element);
            }
          }
        }
      } else if (node.type === "root") {
        for (const child of node.children) {
          if (child.type === "element") {
            visit(child as Element);
          }
        }
      }
    };
    visit(tree);
  };
};

/** 코드 블록에 복사 버튼을 얹는다. 버튼은 블록에 마우스를 올렸을 때만 보인다. */
function CodeBlock(props: any) {
  const ref = useRef<HTMLPreElement>(null);
  const [copied, setCopied] = useState(false);
  const copy = () => {
    const text = ref.current?.innerText ?? "";
    navigator.clipboard
      .writeText(text.replace(/\n$/, ""))
      .then(() => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      })
      .catch(() => {});
  };
  return (
    <div className="code-block">
      <button type="button" className="code-copy" onClick={copy} aria-label="코드 복사">
        {copied ? "복사됨" : "복사"}
      </button>
      <pre ref={ref} {...props} />
    </div>
  );
}

const highlighter = (await createHighlighterCore({
  themes: [
    import("shiki/themes/github-light.mjs"),
    import("shiki/themes/github-dark.mjs"),
  ],
  langs: [
    import("shiki/langs/typescript.mjs"),
    import("shiki/langs/javascript.mjs"),
    import("shiki/langs/python.mjs"),
    import("shiki/langs/bash.mjs"),
    import("shiki/langs/yaml.mjs"),
    import("shiki/langs/json.mjs"),
    import("shiki/langs/markdown.mjs"),
    import("shiki/langs/sql.mjs"),
  ],
  loadWasm: getWasm,
  engine: createJavaScriptRegexEngine(),
})) as unknown as HighlighterGeneric<any, any>;

// 저장형 XSS 방어 (2026-07-02 보안감사): rehypeRaw가 .md 안의 raw HTML을
// hast로 통과시키므로, 그 직후 sanitize로 위험 요소(iframe/srcdoc·script·on*·javascript:)를 제거한다.
// 신뢰 플러그인(callouts·shiki·katex·tag-chip·wiki-link·scr)은 sanitize 이후에 돌아 영향받지 않는다.
// code에는 bare className을 허용 — remark-math가 sanitize 이전에 붙이는 math-inline/math-display를
// 보존하기 위함(className은 실행 불가한 inert 속성이라 XSS 벡터 아님).
const sanitizeSchema = {
  ...defaultSchema,
  // 문서에 박아 넣은 base64 그림(data:image/...)을 살린다. src는 img에서만 허용되므로 실행 경로가 아니다.
  protocols: {
    ...defaultSchema.protocols,
    src: [...(defaultSchema.protocols?.src ?? []), "data"],
  },
  attributes: {
    ...defaultSchema.attributes,
    code: [
      ...(defaultSchema.attributes?.code || []).filter(
        (a: unknown) => !(Array.isArray(a) && a[0] === "className"),
      ),
      "className",
    ],
  },
} as typeof defaultSchema;

/** 색을 입히면 코드 블록이 새 노드로 바뀌며 줄 번호를 잃는다. 앞에서 적어 두었다가 같은 자리에 다시 단다. */
const keepCodeLines: Plugin<[], Root> = () => (tree, file) => {
  const at: { parent: Root | Element; index: number; line: unknown }[] = [];
  const walk = (parent: Root | Element) =>
    parent.children.forEach((c, index) => {
      if (c.type !== "element") return;
      if (c.tagName === "pre" && c.properties?.dataLine) at.push({ parent, index, line: c.properties.dataLine });
      else walk(c);
    });
  walk(tree);
  file.data.codeLines = at;
};
const restoreCodeLines: Plugin<[], Root> = () => (_tree, file) => {
  for (const { parent, index, line } of file.data.codeLines as { parent: Root | Element; index: number; line: string }[]) {
    // 색을 입힌 것은 root에 싸여 들어온다
    const got = parent.children[index] as Root | Element;
    const pre = got?.type === "root" ? got.children[0] : got;
    if (pre?.type === "element" && pre.tagName === "pre") pre.properties = { ...pre.properties, dataLine: line };
  }
};

const processor = unified()
  .use(remarkParse)
  .use(remarkFrontmatter, ["yaml"])
  .use(remarkShowBrokenFrontmatter)
  .use(remarkGfm)
  .use(remarkMath)
  .use(remarkRehype, { allowDangerousHtml: true })
  .use(rehypeRaw)
  .use(rehypeSanitize, sanitizeSchema)
  .use(rehypeCallouts)
  .use(rehypeLineNumbers)
  .use(keepCodeLines)
  // 듀얼 테마: 라이트는 인라인 color, 다크는 --shiki-dark 변수로 내보내고
  // global.css의 prefers-color-scheme 미디어 쿼리가 전환한다.
  .use(rehypeShikiFromHighlighter, highlighter, {
    themes: { light: "github-light", dark: "github-dark" },
    defaultColor: "light",
  })
  .use(restoreCodeLines)
  .use(rehypeKatex)
  .use(rehypeTagChips)
  .use(rehypeWikiLinks)
  .use(rehypeScrSemantics)
  .use(rehypeHighlight)
  // 위키 임베드(![[그림.png]])를 그림으로 바꾸려면 rehypeWikiLinks 뒤에 돌아야 한다
  .use(rehypeLocalAssets)
  .use(rehypeFigures)
  .use(rehypeNumericColumns)
  .use(rehypeReact, {
    Fragment,
    jsx,
    jsxs,
    components: {
      "tag-chip": TagChip as any,
      "wiki-link": WikiLink as any,
      "embed-link": ({ title, display: _display }: { title?: string; display?: string }) => {
        const [resolvedPath, setResolvedPath] = useState<string | null | undefined>(undefined);
        useEffect(() => {
          if (!title) return;
          resolvePath(title).then(setResolvedPath);
        }, [title]);
        return <EmbedBlock title={title || ""} path={resolvedPath ?? undefined} isNested={false} />;
      },
      "block-ref": ({ title, blockId, display }: { title?: string; blockId?: string; display?: string }) => {
        const [resolvedPath, setResolvedPath] = useState<string | null | undefined>(undefined);
        useEffect(() => {
          if (!title) return;
          resolvePath(title).then(setResolvedPath);
        }, [title]);
        return <BlockRef title={title || ""} blockId={blockId || ""} display={display} path={resolvedPath ?? undefined} />;
      },
      pre: (props: any) => {
        const child = Array.isArray(props.children)
          ? props.children[0]
          : props.children;
        const lang = child?.props?.className?.match(/language-(\w+)/)?.[1];
        if (lang === "mermaid" || lang === "svg") {
          const code =
            typeof child.props.children === "string"
              ? child.props.children
              : Array.isArray(child.props.children)
                ? child.props.children.join("")
                : "";
          if (lang === "svg") return <SvgBlock code={code.trim()} />;
          return <MermaidBlock code={code.trim()} />;
        }
        return <CodeBlock {...props} />;
      },
    },
  });

export async function renderMarkdown(source: string, data: DocData = {}) {
  const file = await processor.process({ value: source, data: { ...data } });
  return file.result as React.ReactElement;
}
