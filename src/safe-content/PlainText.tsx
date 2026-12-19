import { cn } from "@kleros/ui-components-library/kit";
import type { ReactNode } from "react";
import { addressRuns } from "./addressRuns.ts";
import { TextLink } from "./TextLink.tsx";

/** Plain text keeps its line breaks and spaces, and long words wrap anywhere. */
export const PLAIN_CLASS = cn("whitespace-pre-wrap wrap-anywhere");

/**
 * Creator text unformatted: every word as written, Markdown marks included, and each absolute address in it a link
 * under the same rules as in formatted text (TextLink); an address that may not be a link stays text.
 */
export function plainNodes(text: string): ReactNode[] {
  return addressRuns(text, "markdown").map((run, index) =>
    "address" in run ? (
      <TextLink key={index} href={run.href}>
        {run.address}
      </TextLink>
    ) : (
      run.text
    ),
  );
}

/** A whole text unformatted (plainNodes), as a block. */
export function PlainText({ text, className }: { readonly text: string; readonly className?: string }) {
  return <div className={cn(PLAIN_CLASS, className)}>{plainNodes(text)}</div>;
}
