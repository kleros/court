import { Button } from "@kleros/ui-components-library";
import { InfoCard } from "@kleros/ui-components-library/kit";

export interface StaleNoticeProps {
  /** The reads of what the page shows. */
  reads: readonly { readonly isError: boolean; readonly data: unknown; readonly onRetry: () => void }[];
}

/** Says that values on the page are from before a read that failed; its Retry reads those again. */
export function StaleNotice({ reads }: Readonly<StaleNoticeProps>) {
  const stale = reads.filter(({ isError, data }) => isError && data !== undefined);
  if (stale.length === 0) return null;
  return (
    <div role="status">
      <InfoCard variant="warning">
        <div className="flex flex-col items-start gap-x-4 gap-y-2 sm:flex-row sm:items-center">
          <span>This page could not refresh. What you see may be out of date.</span>
          <span className="sm:-my-2">
            <Button
              variant="secondary"
              small
              text="Retry"
              onPress={() => {
                for (const read of stale) read.onRetry();
              }}
            />
          </span>
        </div>
      </InfoCard>
    </div>
  );
}
