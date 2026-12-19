import { cn, Stack } from "@kleros/ui-components-library/kit";
import { useEffect, type ReactNode } from "react";
import { prepareFormatting, SafeMarkdown, type SafeMarkdownProps } from "../../safe-content/index.ts";
import { SectionBar } from "../SectionBar/index.ts";
import { StrokeIcon, type StrokeIconProps } from "../StrokeIcon/index.ts";

export interface PolicySectionProps extends Pick<SafeMarkdownProps, "onNavigate" | "LeavingLink" | "onError"> {
  /** The section bar's icon. */
  icon: StrokeIconProps["name"];
  /** The section's title ("Required Skills", "Court Policy"). */
  title: string;
  /** Creator texts in Markdown, shown in full one after another (a policy's description, then its summary). */
  texts?: readonly { readonly id: string; readonly text: string }[];
  /** Shown in place of the texts: their read's loading rows or failure block. */
  children?: ReactNode;
  /** Extra classes, merged last. */
  className?: string;
}

/** The reading text: 18/28 from 640 px (16/24 below), across the card's width. */
const READING = "text-base sm:text-lg";

/**
 * A section of creator text inside a card: a hairline, the section bar, then the texts through SafeMarkdown in the
 * reading size across the card, starting 88 px in from 1280 px (64 + the 24 px padding), the tab's width plus 8.
 */
export function PolicySection({
  icon,
  title,
  texts = [],
  children,
  onNavigate,
  LeavingLink,
  onError,
  className,
}: Readonly<PolicySectionProps>) {
  // The section shows (its loading rows) before its texts download: the formatter starts now, so they need not wait for it.
  useEffect(() => {
    prepareFormatting();
  }, []);
  return (
    <section aria-label={title} className={cn("border-klerosUIComponentsStroke border-t", className)}>
      <SectionBar icon={<StrokeIcon name={icon} />} title={title} />
      <Stack gap={3} className="px-4 py-4 sm:px-6 sm:py-6 xl:ml-16">
        {children ??
          texts.map(({ id, text }) => (
            <SafeMarkdown
              key={id}
              text={text}
              onNavigate={onNavigate}
              LeavingLink={LeavingLink}
              onError={onError}
              className={READING}
            />
          ))}
      </Stack>
    </section>
  );
}
