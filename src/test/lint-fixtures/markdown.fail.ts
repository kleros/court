// A shipped file outside src/safe-content importing the Markdown formatter's packages, statically and through import().
export { default as Markdown } from "react-markdown";
export { unified } from "unified";
export { default as remarkParse } from "remark-parse";
export { default as remarkRehype } from "remark-rehype";
export { toJsxRuntime } from "hast-util-to-jsx-runtime";
export { urlAttributes } from "html-url-attributes";
export { visit } from "unist-util-visit";
export { VFile } from "vfile";
export const loadParser = () => import("remark-parse");
