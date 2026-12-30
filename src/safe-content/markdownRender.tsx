import { cn } from "@kleros/ui-components-library/kit";
import type { Element, Root, RootContent } from "hast";
import { toJsxRuntime, type Components, type ExtraProps } from "hast-util-to-jsx-runtime";
import { urlAttributes } from "html-url-attributes";
import type { ComponentProps, JSX, ReactNode } from "react";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";
import { visit, SKIP } from "unist-util-visit";
import { PLAIN_RUN } from "./formatProtocol.ts";
import { linkTarget } from "./linkTarget.ts";
import { LinkedPicture, Picture } from "./Picture.tsx";
import { pictureSource, type PictureSource } from "./pictureCheck.ts";
import { PLAIN_CLASS, plainNodes } from "./PlainText.tsx";
import { TextLink } from "./TextLink.tsx";

declare module "hast" {
  interface ElementData {
    /** Where a picture's bytes are, as prepareTree judged its address; undefined for one that is never shown. */
    picture?: PictureSource | undefined;
  }
}

/** Every element CommonMark gives, and the worker's unformatted run; any other element is unwrapped to its children. */
const ELEMENTS: ReadonlySet<string> = new Set([
  "a",
  "blockquote",
  "br",
  "code",
  "em",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "hr",
  "img",
  "li",
  "ol",
  "p",
  "pre",
  "strong",
  "ul",
  PLAIN_RUN,
]);

/** An address attribute's value as the formatter keeps it: a link that may be one, else empty. */
function keptUrl(element: Element, attribute: string, value: string, pageUrl: string): string {
  if (element.tagName === "a" && attribute === "href") return linkTarget(value, pageUrl).kind === "text" ? "" : value;
  return "";
}

/**
 * react-markdown 9.1.0's own steps after parsing, on the worker's tree (changed in place): raw HTML becomes text, every
 * address attribute goes through the formatter's own rule (keptUrl, not react-markdown's default, which keeps more
 * schemes), and an element CommonMark does not make is unwrapped. Each link is judged again where it is drawn
 * (TextLink); a picture is drawn from what is found here, and one without it is never shown.
 */
export function prepareTree(tree: Root, pageUrl: string): Root {
  // A text may name one picture in many places, and judging one written in the text decodes it: once per address.
  const pictures = new Map<unknown, PictureSource | undefined>();
  visit(tree, (node, index, parent) => {
    if (parent === undefined || index === undefined) return;
    if (node.type === "raw") {
      parent.children[index] = { type: "text", value: node.value };
      return index;
    }
    if (node.type !== "element") return;
    if (!ELEMENTS.has(node.tagName)) {
      parent.children.splice(index, 1, ...node.children);
      return index;
    }
    if (node.tagName === "img") {
      const address = node.data?.address;
      if (!pictures.has(address)) pictures.set(address, pictureSource(address?.src));
      // The address stays: React may draw a text twice, and the second run needs it.
      node.data = { ...node.data, picture: pictures.get(address) };
    }
    for (const attribute of Object.keys(node.properties)) {
      const tags = Object.hasOwn(urlAttributes, attribute) ? urlAttributes[attribute] : undefined;
      if (tags === null || tags?.includes(node.tagName))
        node.properties[attribute] = keptUrl(node, attribute, String(node.properties[attribute] ?? ""), pageUrl);
    }
    return node.tagName === PLAIN_RUN ? SKIP : undefined;
  });
  return tree;
}

/** The elements that stand on rows of their own. */
const BLOCK_TAG = /^(?:blockquote|h[1-6]|hr|li|ol|p|pre|ul)$/;

const isBlock = (node: Root | RootContent) => node.type === "element" && BLOCK_TAG.test(node.tagName);

/** Whether a node ends its row: a hard break, or an unformatted run that holds the source of one. */
const endsRow = (node: RootContent | undefined) =>
  node?.type === "element" &&
  (node.tagName === "br" ||
    (node.tagName === PLAIN_RUN && node.children.some((child) => child.type === "text" && child.value.endsWith("\n"))));

/**
 * A copy of prepareTree's tree with only the line breaks its writer made, each a "\n" outside code, for a text drawn
 * with `whitespace-pre-line`. The formatter (mdast-util-to-hast 13.2.1) adds text nodes "\n" of its own in two places:
 * after each hard break, and before, between and after what a root, quote, list or list item holds. Those go, except
 * between two nodes drawn in one row (raw HTML and what is beside it, unformatted runs), where the writer has a line
 * break too. The tree given stays as it is, because React may draw a text twice: with the formatter's "\n" gone, a
 * `&#10;` that the writer put after a hard break would be taken for it.
 */
export function keepLineBreaks<T extends Root | RootContent>(node: T): T {
  if (node.type === "text") return { ...node, value: node.value.replace(/\r\n?/g, "\n") };
  if (node.type !== "root" && node.type !== "element") return node;
  if (node.type === "element" && (node.tagName === "code" || node.tagName === PLAIN_RUN)) return node;
  const nodes: RootContent[] = node.children;
  const kept = nodes.filter((child, index) => {
    if (child.type !== "text" || child.value !== "\n") return true;
    const before = nodes[index - 1];
    return !endsRow(before) && !isBlock(before ?? node) && !isBlock(nodes[index + 1] ?? node);
  });
  return { ...node, children: kept.map((child) => keepLineBreaks(child)) };
}

type Props<Tag extends keyof JSX.IntrinsicElements> = ComponentProps<Tag>;

/** A block's place in the text: 12 px under the block above it, none at the top. */
const BLOCK = cn("mt-3 first:mt-0");

/**
 * A heading of the text, two levels down (the page's title and its section's stand above it) and at the text's own
 * size: a first-level one with 32 px above it, a deeper one 24 px; whatever follows it 8 px below, another heading
 * included (the heading sets the top margin of the element after it).
 */
function heading(level: 1 | 2 | 3 | 4 | 5 | 6) {
  const HeadingTag = `h${String(Math.min(level + 2, 6))}` as "h3";
  const space = level === 1 ? "mt-8" : "mt-6";
  return function Heading({ children }: Props<"h1">) {
    return <HeadingTag className={`${space} font-semibold first:mt-0 [&+*]:mt-2`}>{children}</HeadingTag>;
  };
}

/**
 * One component per element: only the attributes each one names reach the page, so nothing else the tree holds (event
 * handlers, styles, ids) does.
 */
const COMPONENTS = {
  a: ({ href, title, children }: Props<"a">) => (
    <TextLink href={href} title={title}>
      {children}
    </TextLink>
  ),
  img: ({ node, alt, title }: Props<"img"> & ExtraProps) => (
    <Picture source={node?.data?.picture} alt={alt} title={title} />
  ),
  p: ({ children }: Props<"p">) => <p className={BLOCK}>{children}</p>,
  h1: heading(1),
  h2: heading(2),
  h3: heading(3),
  h4: heading(4),
  h5: heading(5),
  h6: heading(6),
  ul: ({ children }: Props<"ul">) => <ul className={cn(BLOCK, "list-disc pl-6")}>{children}</ul>,
  ol: ({ children, start }: Props<"ol">) => (
    <ol start={start} className={cn(BLOCK, "list-decimal pl-6")}>
      {children}
    </ol>
  ),
  li: ({ children }: Props<"li">) => (
    <li className="mt-2 first:mt-0 marker:text-klerosUIComponentsSecondaryText">{children}</li>
  ),
  blockquote: ({ children }: Props<"blockquote">) => (
    <blockquote
      className={cn(BLOCK, "border-l-4 border-klerosUIComponentsStroke pl-4 text-klerosUIComponentsSecondaryText")}
    >
      {children}
    </blockquote>
  ),
  pre: ({ children }: Props<"pre">) => (
    <pre
      className={cn(
        BLOCK,
        "overflow-x-auto rounded-base border border-klerosUIComponentsStroke bg-klerosUIComponentsLightBackground p-3 font-mono text-sm [&>code]:bg-transparent [&>code]:p-0",
      )}
    >
      {children}
    </pre>
  ),
  code: ({ children }: Props<"code">) => (
    <code className="rounded-base bg-klerosUIComponentsLightBackground px-1 font-mono text-sm">{children}</code>
  ),
  em: ({ children }: Props<"em">) => <em className="italic">{children}</em>,
  strong: ({ children }: Props<"strong">) => <strong className="font-semibold">{children}</strong>,
  hr: () => <hr className={cn(BLOCK, "border-klerosUIComponentsStroke")} />,
  br: () => <br />,
  // Not an HTML element: the worker's name for text nested past its bound, shown unformatted.
  [PLAIN_RUN]: ({ children }: { readonly children?: ReactNode }) => (
    <span className={PLAIN_CLASS}>{typeof children === "string" ? plainNodes(children) : children}</span>
  ),
} as Partial<Components>;

/** The same, with each picture as its link alone. */
const LINKED_PICTURES: Partial<Components> = {
  ...COMPONENTS,
  img: ({ node }: Props<"img"> & ExtraProps) => <LinkedPicture source={node?.data?.picture} />,
};

/** The prepared tree as React elements; with `picturesAsLinks`, no picture of it is drawn or asked for. */
export function renderTree(tree: Root, picturesAsLinks = false): ReactNode {
  return toJsxRuntime(tree, {
    Fragment,
    jsx,
    jsxs,
    components: picturesAsLinks ? LINKED_PICTURES : COMPONENTS,
    ignoreInvalidStyle: true,
    passKeys: true,
    passNode: true,
  });
}
