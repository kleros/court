import { stakeTokenId } from "../../core/index.ts";
import { showsFailure, type RewardsRead } from "../../data/index.ts";
import { useSubject } from "../../routing/index.ts";
import { AmountText, CAPS_LABEL, cn, nativeUnit, Skeleton } from "../../ui/index.ts";
import { FailedRow, HomeCard } from "./HomeCard.tsx";

interface RewardsCardProps {
  /** Undefined while the page shows no account: the card is its head alone. */
  readonly read: RewardsRead | undefined;
}

/** What the juror earned and lost by coherence, net: the chain's coin and PNK. */
export function RewardsCard({ read }: RewardsCardProps) {
  const { chainId } = useSubject();
  const coin = nativeUnit(chainId);
  const totals = [
    { value: read?.data?.eth, symbol: coin.symbol, fractionDigits: coin.rewardDigits },
    { value: read?.data?.pnk, symbol: stakeTokenId(chainId), fractionDigits: 0 },
  ];
  return (
    <HomeCard tab="award" title="Coherence Rewards">
      {read !== undefined && showsFailure(read) && (
        <FailedRow read={read} text={read.errorTitle} retryLabel="Retry rewards" />
      )}
      {read !== undefined && !showsFailure(read) && (
        <dl className="flex flex-wrap gap-y-4 py-4">
          {totals.map(({ value, ...unit }) => (
            <div
              key={unit.symbol}
              className="not-first:border-klerosUIComponentsStroke flex min-w-max flex-1 flex-col gap-1 px-4 not-first:border-l sm:pl-6"
            >
              <dt className={cn("text-klerosUIComponentsSecondaryText", CAPS_LABEL)}>Total</dt>
              <dd className="text-xl">
                {value === undefined ? <Skeleton className="h-7 w-24" /> : <AmountText value={value} {...unit} />}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </HomeCard>
  );
}
