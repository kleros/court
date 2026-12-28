import type { UseQueryResult } from "@tanstack/react-query";

/**
 * What a frame or page section passes the UI library's QueryState for one read. The error itself is left out on
 * purpose: QueryState prints an Error's message, and no service or viem text reaches the screen, so the failure shows
 * `errorTitle`, a fixed text, with Retry.
 */
export interface SectionData<T> {
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly data: T | undefined;
  readonly onRetry: () => void;
  readonly errorTitle: string;
}

/** The section view of `query`, its failure shown as `errorTitle`; its Retry joins a read that is under way. */
export function sectionData<T>(query: UseQueryResult<T>, errorTitle: string): SectionData<T> {
  return {
    isPending: query.isPending,
    isError: query.isError,
    data: query.data,
    onRetry: () => {
      void query.refetch({ cancelRefetch: false });
    },
    errorTitle,
  };
}

/** Whether QueryState shows this read's failure: it failed with nothing loaded (a failed refetch keeps the loaded data). */
export const showsFailure = (read: SectionData<unknown>) => read.isError && read.data === undefined;
