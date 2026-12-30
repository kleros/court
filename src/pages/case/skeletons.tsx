import { Skeleton } from "../../ui/index.ts";

/** Stands for the title of a card of the case. On a phone it starts beside the floating tab, as the title does. */
export const TitleSkeleton = () => <Skeleton className="flow-root h-7 w-48 sm:h-6 sm:w-72" />;

/** Stands in the body of a card of the case while what it shows is read; `lines` of text under the first one. */
export const BodySkeleton = ({ lines = 3 }: { readonly lines?: number }) => (
  <div className="flex flex-col gap-3">
    <Skeleton className="h-5 w-64 max-w-full" />
    <Skeleton className="h-4 w-full" count={lines} />
  </div>
);
