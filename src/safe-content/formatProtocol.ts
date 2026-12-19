import type { Root } from "hast";

/** What the page asks the Markdown worker: format `text`, answering with this `id`. */
export interface FormatRequest {
  readonly id: number;
  readonly text: string;
}

/**
 * The worker's answer: the text's HTML tree (react-markdown's own parse steps, raw HTML kept as `raw` nodes for the page
 * to show as text, every element below the nesting bound turned into a PLAIN_RUN element), or `failed` when the text
 * could not be formatted.
 */
export type FormatAnswer =
  { readonly id: number; readonly tree: Root } | { readonly id: number; readonly failed: true };

/** The element the worker puts in place of formatting nested too deep: its children are the source text, unformatted. */
export const PLAIN_RUN = "plain-run";
