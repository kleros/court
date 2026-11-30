import { useState } from "react";
import { isCourtChainId, stakeTokenId, type CourtChainId } from "../core/index.ts";
import { useNativeBalance, usePnkBalance, type SectionData } from "../data/index.ts";
import { writeFallbackChain, type FrameChains } from "../routing/index.ts";
import {
  AccountPanel,
  AccountRow,
  AmountText,
  Button,
  HeaderPopover,
  LiveNotice,
  QueryState,
  type LiveNoticeProps,
  SectionBoundary,
  shortenAddress,
  Skeleton,
} from "../ui/index.ts";
import { disconnectWallet, useWallet, type Wallet } from "../wallet/index.ts";
import { reportEmbeddedWallet, reportRenderError } from "./sentry.ts";
import { useWalletWaits } from "./walletWaits.ts";

/** The native currency's symbol and the fraction digits an amount in it is shown with. */
const NATIVE: Record<CourtChainId, { readonly symbol: string; readonly digits: number }> = {
  1: { symbol: "ETH", digits: 4 },
  100: { symbol: "xDAI", digits: 2 },
  10200: { symbol: "xDAI", digits: 2 },
  11155111: { symbol: "sETH", digits: 4 },
};

/**
 * One balance read: its row while it loads and once it answers. A failure takes the row's place at the popover's full
 * width, as the read's own title and Retry, so the other rows stay as they are.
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

/** Whether QueryState shows this read's failure: it failed with no balance loaded (a failed refetch keeps the
 * loaded one on screen). */
const showsFailure = (read: SectionData<bigint>) => read.isError && read.data === undefined;

/**
 * The balances on the wallet's court chain, read while the popover is open: it is mounted only then. When both reads
 * failed, one block at the popover's full width stands for both, with one title and one Retry that reads both again.
 */
function Balances({ chainId, account }: { readonly chainId: CourtChainId; readonly account: `0x${string}` }) {
  const token = stakeTokenId(chainId);
  const native = useNativeBalance(chainId, account, "Balance not loaded");
  const staked = usePnkBalance(chainId, account, `${token} balance not loaded`);
  if (showsFailure(native) && showsFailure(staked))
    return (
      <QueryState
        isLoading={false}
        isError
        data={undefined}
        errorTitle="Balances not loaded"
        onRetry={() => {
          native.onRetry();
          staked.onRetry();
        }}
      >
        {() => null}
      </QueryState>
    );
  return (
    <>
      <BalanceRow label="Balance" read={native} symbol={NATIVE[chainId].symbol} digits={NATIVE[chainId].digits} />
      <BalanceRow label={`${token} Balance`} read={staked} symbol={token} digits={0} />
    </>
  );
}

/** Once per document: a dashboard setting that keeps Connect off is reported the first time it shows. */
let embeddedWalletReported = false;

type Refusal = "embedded-wallet" | "failed";

const REFUSAL_NOTICE: Record<Refusal | "not-configured", LiveNoticeProps> = {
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
 * The account control: Connect Wallet without a wallet, else the account plate and its popover. Connect opens AppKit's
 * window on the page's chain, only through the wallet's connect, and is busy (not pressable) while the header's wallet
 * controls wait (useWalletWaits) and while its own open is pending. A connection the user started stays open in wagmi
 * after AppKit's window closes (a pairing waits until it expires), so it does not make Connect busy: a press opens the
 * window again. The notice it may need (Connect unavailable, or the window failed) goes to the frame's banner region.
 */
export function useAccountControl(wallet: Wallet, storage: Storage | undefined, chains: FrameChains) {
  const state = useWallet();
  const waits = useWalletWaits(wallet.config);
  const [opening, setOpening] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | undefined>();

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
              void disconnectWallet(wallet.config);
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
    return { control, notice: undefined };
  }

  const busy = waits || opening;
  const unavailable = !wallet.canConnect
    ? "not-configured"
    : refusal === "embedded-wallet"
      ? "embedded-wallet"
      : undefined;
  const press = async () => {
    setOpening(true);
    setRefusal(undefined);
    const result = await wallet.connect.open(chains.pageChain);
    setOpening(false);
    if (result.ok) return;
    if (result.reason === "embedded-wallet") {
      if (!embeddedWalletReported) reportEmbeddedWallet();
      embeddedWalletReported = true;
      setRefusal("embedded-wallet");
    } else if (result.reason === "failed") setRefusal("failed");
  };
  const control = (
    <Button
      text={busy ? "Connecting" : "Connect Wallet"}
      small
      isLoading={busy}
      isDisabled={busy || unavailable !== undefined}
      onPress={() => void press()}
      className="max-sm:px-0"
    >
      {/* The library names a Button with children by its `text`, so the name says "Connecting" while busy; the label
      stays as children, which the busy mark hides, so the button keeps its width when the wallet settles. */}
      <span>Connect Wallet</span>
    </Button>
  );
  const shown = unavailable ?? refusal;
  return { control, notice: shown === undefined ? undefined : <LiveNotice {...REFUSAL_NOTICE[shown]} /> };
}
