import type { ErrorInfo, ReactNode } from "react";
import { useNavigate } from "react-router";
import { stakeTokenId, type CourtChainId } from "../../core/index.ts";
import {
  courtName,
  useCourtParams,
  useCourtPolicyUri,
  useCourtStake,
  showsFailure,
  useJuror,
  useNativeBalance,
  usePnkBalance,
  usePolicy,
  type ReadSubject,
  type SectionData,
} from "../../data/index.ts";
import { paths, useSubject, type PageProps } from "../../routing/index.ts";
import {
  AmountText,
  BalanceBand,
  Button,
  Card,
  ConnectPrompt,
  CourtCard,
  EmptyState,
  ErrorState,
  FailedFigure,
  formatAmountText,
  formatAmountUpTo,
  nativeUnit,
  PageHead,
  PageLink,
  QueryState,
  ScreenPage,
  SectionBoundary,
  Skeleton,
  Stack,
  StrokeIcon,
} from "../../ui/index.ts";
import { useConnect, useWallet } from "../../wallet/index.ts";
import { RouterLink } from "./links.tsx";

export interface CourtsPageProps extends PageProps {
  /** Reports a section that failed to draw, once; injected, so pages import no reporting code. */
  readonly onError: (error: unknown, errorInfo: ErrorInfo) => void;
}

/** The chains PNK can be bought on through the app. */
const BUY_PNK_CHAINS: ReadonlySet<CourtChainId> = new Set([1, 100]);

const POLICY_ERROR = "The court policy could not load.";

const STAKED_HELP = "The more you stake, the higher your chances of being drawn as a juror.";
const LOCKED_HELP = [
  "These PNK are locked in active disputes for potential redistribution.",
  "PNK is locked when you are drawn in a case and unlocked once the case is executed after its final ruling.",
];

/**
 * One amount read: a Skeleton while it loads, its failure block when it failed with nothing loaded (a failed refetch
 * keeps the loaded amount), else the amount. A zero is an amount.
 */
function Amount({
  read,
  symbol,
  fractionDigits,
  className,
}: {
  readonly read: SectionData<bigint>;
  readonly symbol: string;
  readonly fractionDigits: number;
  readonly className?: string;
}) {
  return (
    <QueryState
      isLoading={read.isPending}
      isPending={read.isPending}
      isError={read.isError}
      data={read.data}
      onRetry={read.onRetry}
      errorTitle={read.errorTitle}
      isEmpty={() => false}
      loading={<Skeleton className="h-7 w-24" />}
    >
      {(value) => <AmountText value={value} symbol={symbol} fractionDigits={fractionDigits} className={className} />}
    </QueryState>
  );
}

/**
 * One balance in the band's wallet face: its amount, or, when its read failed with nothing loaded, a FailedFigure in the
 * same slot whose words name the unit, because the band's figures have no labels. QueryState has no compact error form,
 * so the failed state is drawn here instead of its failure block.
 */
function WalletFigure({
  read,
  symbol,
  fractionDigits,
  className,
  failedClassName,
}: {
  readonly read: SectionData<bigint>;
  readonly symbol: string;
  readonly fractionDigits: number;
  /** The amount's type size. */
  readonly className: string;
  /** The failed figure's type size. */
  readonly failedClassName: string;
}) {
  if (showsFailure(read))
    return (
      <FailedFigure
        text={`${symbol} not loaded`}
        title={read.errorTitle}
        retryLabel={`Retry ${symbol} balance`}
        onRetry={read.onRetry}
        className={failedClassName}
      />
    );
  return <Amount read={read} symbol={symbol} fractionDigits={fractionDigits} className={className} />;
}

/**
 * The band's wallet face: the staked token's balance, then the native balance, each in its own slot. When both reads
 * failed, one "Not loaded" stands for both, with one Retry that reads both again.
 */
function WalletBalances({ chainId, account }: { readonly chainId: CourtChainId; readonly account: `0x${string}` }) {
  const token = stakeTokenId(chainId);
  const unit = nativeUnit(chainId);
  const staked = usePnkBalance(chainId, account, `${token} balance not loaded`);
  const native = useNativeBalance(chainId, account, `${unit.symbol} balance not loaded`);
  if (showsFailure(staked) && showsFailure(native))
    return (
      <FailedFigure
        text="Not loaded"
        title={[staked.errorTitle, native.errorTitle]}
        retryLabel="Retry both balances"
        onRetry={() => {
          staked.onRetry();
          native.onRetry();
        }}
        className="text-base"
      />
    );
  return (
    <>
      <WalletFigure read={staked} symbol={token} fractionDigits={0} className="text-xl" failedClassName="text-base" />
      <WalletFigure
        read={native}
        symbol={unit.symbol}
        fractionDigits={unit.balanceDigits}
        className="text-sm"
        failedClassName="text-sm"
      />
    </>
  );
}

/** The juror's band: the wallet's balances, then the totals staked and locked from the juror read. */
function JurorBand({
  chainId,
  account,
  staked,
  locked,
}: {
  readonly chainId: CourtChainId;
  readonly account: `0x${string}`;
  readonly staked: bigint;
  readonly locked: bigint;
}) {
  const token = stakeTokenId(chainId);
  return (
    <BalanceBand
      wallet={<WalletBalances chainId={chainId} account={account} />}
      staked={<AmountText value={staked} symbol={token} fractionDigits={0} className="text-2xl" />}
      locked={<AmountText value={locked} symbol={token} fractionDigits={0} />}
      stakedHelp={[`${formatAmountUpTo(staked, 10)} ${token}`, STAKED_HELP]}
      lockedHelp={[`${formatAmountText(locked, 0)} ${token}`, ...LOCKED_HELP]}
    />
  );
}

/** The band's place while the juror read loads. */
function BandLoading() {
  return (
    <div className="bg-klerosUIComponentsMediumPurple px-4 py-4 sm:px-6 lg:h-28">
      <Skeleton count={2} className="my-2 h-6 max-w-sm" />
    </div>
  );
}

/**
 * A court the juror stakes in: its name from its policy (a failed download names it "Court #<id>" with Retry), the
 * juror's stake in it and its reward per coherent vote, each read failing alone; and its link to Join a Court on it.
 */
function JurorCourt({ subject, courtId }: { readonly subject: ReadSubject; readonly courtId: bigint }) {
  const uri = useCourtPolicyUri(subject, courtId, POLICY_ERROR);
  const policy = usePolicy(subject, uri.data, POLICY_ERROR);
  const stake = useCourtStake(subject, courtId, "Stake not loaded");
  const params = useCourtParams(subject, courtId, "Reward not loaded");
  // A read that failed with nothing loaded; a failed refetch keeps the name it loaded.
  const failedName = [uri, policy].find(showsFailure);
  const numberedName = `Court #${courtId.toString()}`;
  const name = failedName === undefined ? courtName(courtId, policy) : numberedName;
  const unit = nativeUnit(subject.chainId);
  return (
    <CourtCard
      name={name}
      nameNote={failedName !== undefined && <ErrorState title={failedName.errorTitle} onRetry={failedName.onRetry} />}
      details={
        <PageLink
          to={paths.joinCourt(subject.chainId, courtId)}
          linkAs={RouterLink}
          variant="card"
          aria-label={`Court Details: ${name ?? numberedName}`}
        >
          Court Details
        </PageLink>
      }
      figures={[
        {
          label: "Current Stake",
          value: <Amount read={stake} symbol={stakeTokenId(subject.chainId)} fractionDigits={0} />,
        },
        {
          label: "Coherence Reward",
          value: (
            <Amount
              read={{ ...params, data: params.data?.feeForJuror }}
              symbol={unit.symbol}
              fractionDigits={unit.rewardDigits}
            />
          ),
        },
      ]}
    />
  );
}

/** The card list's place while the juror read loads. */
function CourtsLoading() {
  return (
    <Card fluid className="relative min-w-0 overflow-hidden p-4 sm:p-6">
      <Skeleton count={3} className="my-2 h-8" />
    </Card>
  );
}

/**
 * The Courts page: the head with Buy PNK (Mainnet and Gnosis) and Join a Court; then, with a wallet on a court chain,
 * the juror's band in the head and a card per court they stake in, in slot order, or the words for no court yet;
 * without a wallet one prompt to connect and no personal read. While wagmi restores a remembered wallet or checks the
 * installed ones at load, the loading state, never the prompt. Every figure is the page's chain's.
 */
export function CourtsPage({ chainLabel, onError }: Readonly<CourtsPageProps>) {
  const subject = useSubject();
  const wallet = useWallet();
  const connect = useConnect();
  const navigate = useNavigate();
  const juror = useJuror(subject, "Your courts could not load.");
  const { chainId, account } = subject;

  const actions = (
    <>
      {BUY_PNK_CHAINS.has(chainId) && (
        <Button
          variant="secondary"
          text="Buy PNK"
          className="max-sm:flex-1"
          onPress={() => {
            void navigate(paths.tokens(chainId));
          }}
        />
      )}
      <Button
        text="Join a Court"
        className="max-sm:flex-1"
        onPress={() => {
          void navigate(paths.joinCourt(chainId));
        }}
      />
    </>
  );

  let band: ReactNode;
  let body: ReactNode;
  if (account !== undefined) {
    const { data } = juror;
    if (data !== undefined && data.courtIds.length > 0)
      band = (
        <SectionBoundary failure="Your balances could not be shown." onError={onError}>
          <JurorBand chainId={chainId} account={account} staked={data.stakedTokens} locked={data.lockedTokens} />
        </SectionBoundary>
      );
    else if (juror.isPending) band = <BandLoading />;
    body = (
      <QueryState
        isLoading={juror.isPending}
        isPending={juror.isPending}
        isError={juror.isError}
        data={juror.data}
        onRetry={juror.onRetry}
        errorTitle={juror.errorTitle}
        isEmpty={() => false}
        loading={<CourtsLoading />}
      >
        {({ courtIds }) =>
          courtIds.length === 0 ? (
            <Card fluid className="relative min-w-0 overflow-hidden">
              <EmptyState
                icon={<StrokeIcon name="scales" className="text-klerosUIComponentsSecondaryPurple size-8" />}
                title="You have not joined any courts yet"
                description="Click “Join a Court” above to stake PNK and start earning rewards as a juror."
              />
            </Card>
          ) : (
            <Stack gap={4}>
              {courtIds.map((courtId) => (
                <SectionBoundary key={courtId.toString()} failure="The court could not be shown." onError={onError}>
                  <JurorCourt subject={subject} courtId={courtId} />
                </SectionBoundary>
              ))}
            </Stack>
          )
        }
      </QueryState>
    );
  } else if (connect.waiting) {
    band = <BandLoading />;
    body = <CourtsLoading />;
  } else if (wallet.kind !== "connected")
    body = <ConnectPrompt busy={connect.busy} isDisabled={connect.disabled} onPress={() => connect.press(chainId)} />;

  return (
    <ScreenPage>
      <PageHead title="Courts" chain={chainLabel} actions={actions} lower={band}>
        <p>Select courts and stake PNK</p>
      </PageHead>
      {body}
    </ScreenPage>
  );
}
