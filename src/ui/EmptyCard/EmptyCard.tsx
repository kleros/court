import type { ReactNode } from "react";
import { Card } from "@kleros/ui-components-library";
import { cn, EmptyState } from "@kleros/ui-components-library/kit";
import { StrokeIcon, type StrokeIconProps } from "../StrokeIcon/index.ts";

export interface EmptyCardProps {
  /** The line icon over the title, drawn 32 px in SecondaryPurple. */
  icon: StrokeIconProps["name"];
  /** The headline, under the icon. */
  title: string;
  /** A line under the headline, in SecondaryText. */
  description?: string;
  /** A control under the text, shown as given. */
  action?: ReactNode;
  /** Extra classes for the card, merged last. */
  className?: string;
}

/** A full-width card holding the library's EmptyState; className can change the card's width. */
export function EmptyCard({ icon, title, description, action, className }: Readonly<EmptyCardProps>) {
  return (
    <Card fluid className={cn("relative min-w-0 overflow-hidden", className)}>
      <EmptyState
        icon={<StrokeIcon name={icon} className="text-klerosUIComponentsSecondaryPurple size-8" />}
        title={title}
        description={description}
        action={action}
      />
    </Card>
  );
}
