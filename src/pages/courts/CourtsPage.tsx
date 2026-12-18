import { useId, type ErrorInfo, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { stakeTokenId, unstakeChangesNothing, type CourtChainId } from "../../core/index.ts";
import {
  useCourtCardStake,
  useCourtParams,
  REQUEST_IN_FLIGHT,
  showsFailure,
  useJuror,
  useNativeBalance,
  usePnkBalance,
  useSendingCourts,
  useSendLock,
  useUnstakingCourts,
  type ReadSubject,
  type SectionData,
} from "../../data/index.ts";
import { paths, useSubject, type PageProps } from "../../routing/index.ts";
import {
  AmountText,
  Button,
  Card,
  ConnectButton,
  EmptyCard,
  ErrorState,
  FailedFigure,
  formatAmountText,
  formatAmountUpTo,
  InfoCard,
  nativeUnit,
  Page,
  PageHead,
  PageLink,
  QueryState,
  QueuedFigure,
  SCREEN_PAGE,
  SectionBoundary,
  Skeleton,
  Stack,
  withUnit,
} from "../../ui/index.ts";
import { useConnect, useWallet } from "../../wallet/index.ts";
import { BalanceBand } from "./BalanceBand.tsx";
import { numberedCourt, useCourtLabel } from "./courtLabel.ts";
import { CourtCard } from "./CourtCard.tsx";
import { RouterLink } from "./links.tsx";
import { useStakePress } from "./stakePress.tsx";
import { useStakeWindow } from "./stakeWindow.tsx";
import { useUnstakeWindow } from "./unstakeWindow.tsx";
import { exitQueued, queuedChange, whyUnstakingChangesNothing } from "./unstakeWindowWords.ts";

export interface CourtsPageProps extends PageProps {
  /** Reports a section that failed to draw, once; injected, so pages import no reporting code. */
  readonly onError: (error: unknown, errorInfo: ErrorInfo) => void;
}

/** The chains PNK can be bought on through the app. */
const BUY_PNK_CHAINS: ReadonlySet<CourtChainId> = new Set([1, 100]);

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

/**
 * The band: the wallet's balances, the staked total and the locked total. The staked total counts queued requests
 * (ExtraViews' total); it is marked Queued while the total the contract applies now differs.
 */
function JurorBand({
  chainId,
  account,
  staked,
  applied,
  locked,
}: {
  readonly chainId: CourtChainId;
  readonly account: `0x${string}`;
  /** ExtraViews' total, queued requests included. */
  readonly staked: bigint;
  /** KlerosLiquid's applied total. */
  readonly applied: bigint;
  readonly locked: bigint;
}) {
  const token = stakeTokenId(chainId);
  const figure = <AmountText value={staked} symbol={token} fractionDigits={0} className="text-2xl" />;
  return (
    <BalanceBand
      wallet={<WalletBalances chainId={chainId} account={account} />}
      staked={applied === staked ? figure : <QueuedFigure>{figure}</QueuedFigure>}
      locked={<AmountText value={locked} symbol={token} fractionDigits={0} />}
      stakedHelp={[withUnit(formatAmountUpTo(staked, 10), token), STAKED_HELP]}
      lockedHelp={[withUnit(formatAmountText(locked, 0), token), ...LOCKED_HELP]}
    />
  );
}

function BandLoading() {
  return (
    <div className="bg-klerosUIComponentsMediumPurple px-4 py-4 sm:px-6 lg:h-28">
      <Skeleton count={2} className="my-2 h-6 max-w-sm" />
    </div>
  );
}

/** What a card's Unstake All can do now: open its window, show its own send as busy, or wait for another send. */
type UnstakeState = "free" | "sending" | "locked";

/**
 * A court the juror has a stake in, now or after the queue runs: its name from its policy (a failed download names it
 * "Court #<id>" with Retry), the juror's stake in it, marked Queued while it is not the applied stake, and its reward
 * per coherent vote, each read failing alone; its link to Join a Court on it; and its buttons, Unstake All and Stake,
 * which open the page's windows on it. Unstake All is off, with the Unstake All window's words for why under the
 * buttons, while the card's read says unstaking changes nothing. Otherwise a stake marked Queued has a note there, in
 * every phase: a queued exit says its stake still applies until the queue runs; any other queued stake says whether
 * staking or unstaking is queued, how much, and the stake that applies until then. A failed refetch keeps the figure,
 * its mark and that note as they were, until the next read that works. The card itself never shows a result.
 */
function JurorCourt({
  subject,
  courtId,
  unstake,
  lockNoteId,
  onUnstake,
  onStake,
}: {
  readonly subject: ReadSubject;
  readonly courtId: bigint;
  readonly unstake: UnstakeState;
  /** The id of the note above the list that says why Unstake All waits, while it shows. */
  readonly lockNoteId: string | undefined;
  readonly onUnstake: (courtId: bigint) => void;
  readonly onStake: (courtId: bigint) => void;
}) {
  // A read that failed with nothing loaded names the court by its number; a failed refetch keeps the name it loaded.
  const { name, failed: failedName } = useCourtLabel(subject, courtId);
  const stake = useCourtCardStake(subject, courtId, "Stake not loaded");
  const params = useCourtParams(subject, courtId, "Reward not loaded");
  const press = useStakePress(subject, () => {
    onStake(courtId);
  });
  const lineId = useId();
  const unit = nativeUnit(subject.chainId);
  const token = stakeTokenId(subject.chainId);
  const read = stake.data;
  // The shown stake counts queued requests, the applied one does not. Both a stake only in the queue and a queued change
  // to an applied stake are marked, because in both the figure is not what the contract holds now.
  const queued = read !== undefined && read.applied !== read.view;
  // A queued exit: the figure is 0, but the stake still applies, so the juror can still be drawn here.
  const exitLine =
    read !== undefined && read.applied > 0n && read.view === 0n ? exitQueued(read.applied, token) : undefined;
  const note = exitLine ?? (queued ? queuedChange(read.view, read.applied, token) : undefined);
  // Off only on a current answer (loaded, its last read did not fail) that says unstaking changes nothing, and never
  // during its own send, which shows busy instead. In any doubt it stays on: the window reads again and decides.
  let reason: string | undefined;
  if (
    unstake !== "sending" &&
    read !== undefined &&
    !stake.isError &&
    unstakeChangesNothing(read.phase, read.applied, read.view)
  )
    reason = whyUnstakingChangesNothing(read.applied, read.view, token);
  // The one line under the buttons: why Unstake All is off, or else the note on a marked figure, which describes no
  // button.
  const line = reason ?? note;
  const describedBy = [lockNoteId, reason === undefined ? undefined : lineId].filter((id) => id !== undefined);
  const amount = <Amount read={{ ...stake, data: read?.view }} symbol={token} fractionDigits={0} />;
  return (
    <CourtCard
      name={name}
      nameNote={failedName !== undefined && <ErrorState title={failedName.errorTitle} onRetry={failedName.onRetry} />}
      details={
        <PageLink
          to={paths.joinCourt(subject.chainId, courtId)}
          linkAs={RouterLink}
          variant="card"
          aria-label={`Court Details: ${name ?? numberedCourt(courtId)}`}
        >
          Court Details
        </PageLink>
      }
      figures={[
        {
          label: "Current Stake",
          value: queued ? <QueuedFigure>{amount}</QueuedFigure> : amount,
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
      actions={
        // The slot is a two-column grid on a phone: this block takes both columns and lays its buttons out the same
        // way, so a failed press's line and the card's line can sit under them at every width.
        <div className="flex flex-col gap-2 max-sm:col-span-2">
          <div className="flex gap-2 max-sm:grid max-sm:grid-cols-2">
            {/* Named by aria-label: the library hides a loading Button's text, and its name with it. */}
            <Button
              variant="secondary"
              text="Unstake All"
              aria-label="Unstake All"
              isLoading={unstake === "sending"}
              isDisabled={unstake === "locked" || reason !== undefined}
              aria-describedby={describedBy.length === 0 ? undefined : describedBy.join(" ")}
              onPress={() => {
                // A loading Button still fires its press.
                if (unstake === "free") onUnstake(courtId);
              }}
            />
            {press.button}
          </div>
          {/* As wide as the buttons: w-0 keeps the sentence out of the block's width, min-w-full gives it that width. */}
          {line === undefined ? null : (
            <p id={lineId} className="w-0 min-w-full text-sm">
              {line}
            </p>
          )}
          {press.failure}
        </div>
      }
    />
  );
}

function CourtsLoading() {
  return (
    <Card fluid className="relative min-w-0 overflow-hidden p-4 sm:p-6">
      <Skeleton count={3} className="my-2 h-8" />
    </Card>
  );
}

/**
 * The Courts page: the head with Buy PNK (Mainnet and Gnosis) and Join a Court; then, with a wallet on a court chain,
 * the juror's band in the head and a card per court they have a stake in now or after the queue runs, in the read's
 * order (core readJurorCourts), or the words for no court yet;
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
  const stakeWindow = useStakeWindow();
  const unstakeWindow = useUnstakeWindow();
  const lock = useSendLock(chainId, account);
  const sending = useSendingCourts(chainId, account);
  const unstaking = useUnstakingCourts(chainId, account);
  const noteId = useId();
  // Why every Unstake All waits, once above the list: a request open in the wallet, which the juror answers there (a
  // send's own included, until the wallet answers it), else a stake send still being processed.
  const lockNote = lock.notice ?? (sending.length > 0 || lock.disabled ? REQUEST_IN_FLIGHT : undefined);
  // Only an Unstake All send shows as busy, on its own court's card: during a stake window's send, that court's Unstake
  // All waits under the note like every other.
  const unstakeState = (courtId: bigint): UnstakeState => {
    if (unstaking.includes(courtId)) return "sending";
    return lockNote === undefined ? "free" : "locked";
  };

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
          <JurorBand
            chainId={chainId}
            account={account}
            staked={data.stakedTokens}
            applied={data.appliedStakedTokens}
            locked={data.lockedTokens}
          />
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
            <EmptyCard
              icon="scales"
              title="You have not joined any courts yet"
              description="Click “Join a Court” above to stake PNK and start earning rewards as a juror."
            />
          ) : (
            <Stack gap={4}>
              {lockNote === undefined ? null : (
                <div id={noteId}>
                  <InfoCard>{lockNote}</InfoCard>
                </div>
              )}
              {courtIds.map((courtId) => (
                <SectionBoundary key={courtId.toString()} failure="The court could not be shown." onError={onError}>
                  <JurorCourt
                    subject={subject}
                    courtId={courtId}
                    unstake={unstakeState(courtId)}
                    lockNoteId={lockNote === undefined ? undefined : noteId}
                    onUnstake={unstakeWindow.open}
                    onStake={stakeWindow.open}
                  />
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
    body = (
      <EmptyCard
        icon="wallet"
        title="Connect your wallet"
        action={
          <div className="pt-2">
            <ConnectButton busy={connect.busy} isDisabled={connect.disabled} onPress={() => connect.press(chainId)} />
          </div>
        }
      />
    );

  return (
    <Page gap={4} className={SCREEN_PAGE}>
      <PageHead title="Courts" chain={chainLabel} actions={actions} lower={band}>
        <p>Select courts and stake PNK</p>
      </PageHead>
      {body}
      {stakeWindow.window}
      {unstakeWindow.window}
    </Page>
  );
}
