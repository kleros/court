import { isCourtChainId, stakeTokenId, type CourtChainId } from "../core/index.ts";
import {
  showsFailure,
  useAtlasSignOut,
  useNativeBalance,
  usePnkBalance,
  useServices,
  type SectionData,
} from "../data/index.ts";
import { writeFallbackChain, type FrameChains } from "../routing/index.ts";
import {
  AccountRow,
  AmountText,
  ConnectButton,
  FailedFigure,
  HeaderPopover,
  LiveNotice,
  nativeUnit,
  QueryState,
  type LiveNoticeProps,
  SectionBoundary,
  shortenAddress,
  Skeleton,
} from "../ui/index.ts";
import {
  disconnectWallet,
  useConnect,
  useWallet,
  type ConnectRefusal,
  type ConnectUnavailable,
  type Wallet,
} from "../wallet/index.ts";
import { AccountPanel } from "./AccountPanel.tsx";
import { reportRenderError } from "./sentry.ts";

/**
 * One balance read: its row while it loads, once it answers, and when it failed with nothing loaded, where the row keeps
 * its label and shows "Not loaded" with the read's Retry. QueryState has no compact error form, so the failed state is
 * drawn here instead of its failure block.
 */
function BalanceRow({
  label,
  read,
  symbol,
  digits,
}: {
  readonly label: string;
  readonly read: SectionData<bigint>;
  readonly symbol: string;
  readonly digits: number;
}) {
  if (showsFailure(read))
    return (
      <AccountRow label={label}>
        <FailedFigure
          text="Not loaded"
          title={read.errorTitle}
          retryLabel={`Retry ${symbol} balance`}
          onRetry={read.onRetry}
        />
      </AccountRow>
    );
  return (
    <QueryState
      // A read with no answer yet is loading: TanStack's pending, which holds no data.
      isLoading={read.isPending}
      isPending={read.isPending}
      isError={read.isError}
      data={read.data}
      onRetry={read.onRetry}
      errorTitle={read.errorTitle}
      // A zero balance is an answer, shown as 0.
      isEmpty={() => false}
      loading={
        <AccountRow label={label}>
          <Skeleton className="h-5 w-20" />
        </AccountRow>
      }
    >
      {(value) => (
        <AccountRow label={label}>
          <AmountText value={value} symbol={symbol} fractionDigits={digits} />
        </AccountRow>
      )}
    </QueryState>
  );
}

/**
 * The balances on the wallet's court chain, read while the popover is open: it is mounted only then. When both reads
 * failed, one row labelled Balances stands for both, "Not loaded" with one Retry that reads both again.
 */
function Balances({ chainId, account }: { readonly chainId: CourtChainId; readonly account: `0x${string}` }) {
  const token = stakeTokenId(chainId);
  const unit = nativeUnit(chainId);
  const native = useNativeBalance(chainId, account, `${unit.symbol} balance not loaded`);
  const staked = usePnkBalance(chainId, account, `${token} balance not loaded`);
  if (showsFailure(native) && showsFailure(staked))
    return (
      <AccountRow label="Balances">
        <FailedFigure
          text="Not loaded"
          title={[native.errorTitle, staked.errorTitle]}
          retryLabel="Retry both balances"
          onRetry={() => {
            native.onRetry();
            staked.onRetry();
          }}
        />
      </AccountRow>
    );
  return (
    <>
      <BalanceRow label="Balance" read={native} symbol={unit.symbol} digits={unit.balanceDigits} />
      <BalanceRow label={`${token} Balance`} read={staked} symbol={token} digits={0} />
    </>
  );
}

const REFUSAL_NOTICE: Record<ConnectUnavailable | ConnectRefusal, LiveNoticeProps> = {
  "not-configured": {
    variant: "info",
    title: "Connecting a wallet is not available",
    msg: "This site is not set up to connect a wallet. Pages can still be read.",
  },
  "embedded-wallet": {
    variant: "error",
    title: "Connecting a wallet is not available",
    msg: "Connect is off until this site's wallet settings are fixed. Pages can still be read.",
  },
  failed: {
    variant: "error",
    title: "The wallet window did not open",
    msg: "Please try Connect Wallet again.",
  },
};

/**
 * The account control: Connect Wallet without a wallet, else the account plate and its popover. Connect is the
 * document's one Connect (useConnect), opened on the page's chain, so it shows the same state as a page's Connect
 * Wallet; the notice it may need (Connect unavailable, or the window failed, after a press here or on a page) goes to
 * the frame's banner region. `popoverConnect` is the same Connect in full width, for the notification settings
 * popover, which covers the header's on phones; its press closes that popover first, so the wallet's window opens
 * pressable.
 */
export function useAccountControl(wallet: Wallet, storage: Storage | undefined, chains: FrameChains) {
  const state = useWallet();
  const connect = useConnect();
  const services = useServices();
  const signOut = useAtlasSignOut();
  const popoverConnect = (close: () => void) => (
    <ConnectButton
      busy={connect.busy}
      isDisabled={connect.disabled}
      onPress={() => {
        close();
        connect.press(chains.pageChain);
      }}
      className="w-full"
    />
  );

  if (state.kind === "connected") {
    const walletChain = state.chainId !== undefined && isCourtChainId(state.chainId) ? state.chainId : undefined;
    const short = shortenAddress(state.address);
    const control = (
      <HeaderPopover
        trigger={{
          variant: "plate",
          label: `Account ${short}`,
          children: <span className="tabular-nums">{short}</span>,
        }}
        title="Account"
        placement="end"
        width="w-70"
      >
        <SectionBoundary failure="The account could not be shown." onError={reportRenderError} className="p-4">
          <AccountPanel
            address={state.address}
            onDisconnect={() => {
              // The chain a later visit without a wallet opens on, then the disconnect; nothing reloads.
              writeFallbackChain(storage, chains.headerChain);
              const departing = state.address;
              // The email notifications sign-in goes after the disconnect, once the wallet shows another account or
              // none: a sign-in answered while it still showed this one is stored by then. While the wallet still
              // shows this account after the attempt, as after a failed disconnect, its sign-in stays.
              void disconnectWallet(wallet.config).then(() => {
                if (services.wallet.account.toLowerCase() !== departing.toLowerCase()) signOut(departing);
              });
            }}
          >
            {walletChain === undefined ? (
              <AccountRow label="Balance">Not available on this network</AccountRow>
            ) : (
              <Balances chainId={walletChain} account={state.address} />
            )}
          </AccountPanel>
        </SectionBoundary>
      </HeaderPopover>
    );
    return { control, popoverConnect, notice: undefined };
  }

  const control = (
    <ConnectButton
      busy={connect.busy}
      isDisabled={connect.disabled}
      onPress={() => connect.press(chains.pageChain)}
      small
      className="max-sm:px-0"
    />
  );
  return {
    control,
    popoverConnect,
    notice: connect.notice === undefined ? undefined : <LiveNotice {...REFUSAL_NOTICE[connect.notice]} />,
  };
}
