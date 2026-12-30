import { cn } from "@kleros/ui-components-library/kit";
import type { Root } from "hast";
import { Component, useEffect, useMemo, useState, type ErrorInfo, type ReactNode } from "react";
import { sharedFormatQueue } from "./formatQueue.ts";
import { keepLineBreaks, prepareTree, renderTree } from "./markdownRender.tsx";
import { PlainText } from "./PlainText.tsx";
import { TextLinksContext, type TextLinks } from "./TextLink.tsx";

/**
 * How long a text waits for its formatting before it shows plain (it is formatted in place when the worker answers):
 * about half a second, so a normal text shows formatted at once and a slow one shows its words soon.
 */
export const PLAIN_AFTER_MS = 500;

/**
 * The longest text that is formatted at all; a longer one stays plain. A normal 4 MB text took about 1.7 s to draw
 * formatted (measured 2026-11-23), so 2 Mi keeps that under a second; real policies are a few kilobytes. The bound
 * counts characters (UTF-16 code units), which drawing time grows with, not the bytes the file takes.
 */
export const MAX_FORMAT_LENGTH = 2 * 1024 * 1024;

export interface SafeMarkdownProps {
  /** Creator text (a court policy's description, summary or required skills), as Markdown. */
  readonly text: string;
  /**
   * The form for a text whose writer may use no Markdown (evidence): each picture is its link alone, nothing of it is
   * drawn or asked for, and each line break in the text shows as one, as in the plain text.
   */
  readonly picturesAsLinks?: boolean;
  /** Shows a path of the app in the same tab, through the router: a link to the court's own origin. */
  readonly onNavigate: (to: string) => void;
  /** Draws each link that leaves the court (the page's link policy). */
  readonly LeavingLink: TextLinks["LeavingLink"];
  /** Reports a crash while drawing the formatted text, once; the text then shows unformatted. */
  readonly onError: (error: unknown, errorInfo: ErrorInfo) => void;
  /** The text's size, colour and column, merged last. */
  readonly className?: string;
}

/** Formatted text: blocks under each other, and long words that wrap anywhere. */
const FORMATTED_CLASS = "min-w-0 wrap-anywhere";

/** What the formatter has for one text: nothing yet, the worker's tree, or `plain` (failed or waited too long). */
interface Formatting {
  readonly text: string;
  readonly tree?: Root;
  readonly plain?: true;
}

/**
 * Starts the formatter's worker before any text is there, so the first text does not wait for the worker's file to load
 * and start: a page calls it when it shows the place of a creator text, before that text has downloaded.
 */
export function prepareFormatting(): void {
  sharedFormatQueue().prepare();
}

function Formatted({
  text,
  picturesAsLinks,
  className,
}: Pick<SafeMarkdownProps, "text" | "picturesAsLinks" | "className">) {
  const tooLong = text.length > MAX_FORMAT_LENGTH;
  const [formatting, setFormatting] = useState<Formatting>({ text });
  useEffect(() => {
    if (tooLong) return undefined;
    // The worker's answer clears this wait, so when it runs this text has no tree: it shows plain, whatever the state
    // still holds for a text shown before it.
    const wait = setTimeout(() => {
      setFormatting({ text, plain: true });
    }, PLAIN_AFTER_MS);
    const cancel = sharedFormatQueue().format(text, (tree) => {
      clearTimeout(wait);
      setFormatting(tree === undefined ? { text, plain: true } : { text, tree });
    });
    return () => {
      clearTimeout(wait);
      cancel();
    };
  }, [text, tooLong]);
  // A result for another text is never shown: the state belongs to the text it was made for.
  const current: Formatting = formatting.text === text ? formatting : { text };
  const { tree } = current;
  // Prepared and drawn while rendering, so a tree that fails either step is caught by the boundary and shows plain.
  const drawn = useMemo(() => {
    if (tree === undefined) return undefined;
    const prepared = prepareTree(tree, window.location.href);
    return renderTree(picturesAsLinks ? keepLineBreaks(prepared) : prepared, picturesAsLinks);
  }, [tree, picturesAsLinks]);
  if (tooLong || current.plain === true) return <PlainText text={text} className={className} />;
  if (drawn === undefined) return <div aria-busy="true" className={className} />;
  return <div className={cn(FORMATTED_CLASS, picturesAsLinks && "whitespace-pre-line", className)}>{drawn}</div>;
}

interface BoundaryProps {
  readonly text: string;
  readonly className: string | undefined;
  readonly onError: SafeMarkdownProps["onError"];
  readonly children: ReactNode;
}

interface BoundaryState {
  readonly failed: boolean;
  /** The text the state is for: another text is formatted again. */
  readonly text: string;
}

/** A crash while drawing the formatted text shows that text plain; the next text is formatted again. */
class FormatBoundary extends Component<BoundaryProps, BoundaryState> {
  override state: BoundaryState = { failed: false, text: this.props.text };

  static getDerivedStateFromProps(props: BoundaryProps, state: BoundaryState): BoundaryState | null {
    return props.text === state.text ? null : { failed: false, text: props.text };
  }

  static getDerivedStateFromError(): Partial<BoundaryState> {
    return { failed: true };
  }

  override componentDidCatch(error: unknown, errorInfo: ErrorInfo) {
    this.props.onError(error, errorInfo);
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    return <PlainText text={this.props.text} className={this.props.className} />;
  }
}

/**
 * Creator text, formatted as Markdown (CommonMark) off the page's main thread, in full: raw HTML shows as text; links
 * follow TextLink's rules (the app's own paths in the app, links that leave through `LeavingLink`, other schemes as
 * text); pictures follow Picture's (none is drawn before its bytes pass the check), or, with `picturesAsLinks`,
 * LinkedPicture's (none is drawn), and each line break in the text shows as one (keepLineBreaks). The text shows plain
 * while it waits for the worker longer than PLAIN_AFTER_MS, when it is longer than MAX_FORMAT_LENGTH, when formatting
 * fails, and after a crash while drawing; plain text keeps every word and each absolute address a link by the same
 * rules.
 */
export function SafeMarkdown({
  text,
  picturesAsLinks,
  onNavigate,
  LeavingLink,
  onError,
  className,
}: SafeMarkdownProps) {
  const links = useMemo(() => ({ onNavigate, LeavingLink }), [onNavigate, LeavingLink]);
  return (
    <TextLinksContext.Provider value={links}>
      <FormatBoundary text={text} className={className} onError={onError}>
        <Formatted text={text} picturesAsLinks={picturesAsLinks} className={className} />
      </FormatBoundary>
    </TextLinksContext.Provider>
  );
}
