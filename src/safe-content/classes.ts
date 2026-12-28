import { cn } from "@kleros/ui-components-library/kit";

/** A link that looks like the library's small secondary Button, which cannot be a link. */
export const OUTLINED_LINK = cn(
  "border-klerosUIComponentsPrimaryBlue text-klerosUIComponentsPrimaryBlue bg-klerosUIComponentsWhiteBackground hover:bg-klerosUIComponentsMediumBlue focus-visible:outline-klerosUIComponentsPrimaryBlue rounded-base inline-flex min-h-8.5 max-w-full items-center gap-3 border px-6 py-1 text-base leading-snug font-semibold focus-visible:outline-2 focus-visible:outline-offset-2",
);
