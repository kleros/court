import type { ReactNode } from "react";
import type { Hex } from "viem";
import { createStakeSession, readStaking, type StakingRead } from "../../core/index.ts";
import { fixtureConfig } from "../../core/testing/rpc-fixture.ts";
import { stakingChain, type StakingSpec } from "../../core/testing/staking-fixture.ts";
import { fakeClock } from "../../core/testing/vote-fixture.ts";
import {
  createQueryClient,
  createServices,
  QueryProvider,
  ServicesProvider,
  type QueryClient,
  type Services,
} from "../../data/index.ts";
import { coreWalletDouble, type CoreWalletAnswers } from "../wallet/coreWalletDouble.ts";

// Test support only: the document's services over a fixture chain, as the data layer's stake hooks get them. Core's
// stake session runs on a fake clock: a wait over 5 s (the 5 min wallet timeout, the 60 s late interval) ends only on
// clock.fireLong(), a shorter one by itself. Receipts are answered from a map the test fills.

/** A receipt as eth_getTransactionReceipt answers it; null = not mined yet; a promise = an answer the test holds. */
export type ReceiptAnswer = { status: string; blockNumber: string; logs: unknown[] } | null | Promise<unknown>;

/** The block the tests' receipts are mined in. */
export const RECEIPT_BLOCK = 0x101n;

/** A mined receipt at RECEIPT_BLOCK. */
export const mined = (logs: unknown[] = [], status = "0x1"): ReceiptAnswer => ({
  status,
  blockNumber: `0x${RECEIPT_BLOCK.toString(16)}`,
  logs,
});

export const txHash = (n: number): Hex => `0x${n.toString(16).padStart(64, "0")}`;

/** Core's waits unless a test sets its own: a poll every 1 s (fires by itself), giving up confirming after 20 s. */
const DEFAULT_TIMING = { confirmTimeoutMs: 20_000, pollIntervalMs: 1_000 };

/** `timing`: core's waits, DEFAULT_TIMING when left out. */
export function stakeServices(
  spec: StakingSpec,
  answers: CoreWalletAnswers = {},
  timing: { readonly confirmTimeoutMs: number; readonly pollIntervalMs: number } = DEFAULT_TIMING,
) {
  const chain = stakingChain(spec);
  const receipts = new Map<string, ReceiptAnswer>();
  /** The chain's latest block, as eth_blockNumber answers it. */
  const node = { block: 0x100n };
  const { config, calls } = fixtureConfig(chain.answers, {
    get blockNumber() {
      return node.block;
    },
    handle: ({ method, params }) =>
      method === "eth_getTransactionReceipt" ? (receipts.get(String(params[0])) ?? null) : undefined,
  });
  const clock = fakeClock();
  const stake = createStakeSession({ clock, timing });
  const double = coreWalletDouble(spec.account, answers, spec.chainId);
  const services: Services = { ...createServices(config, undefined, double.wallet), stake };
  const client: QueryClient = createQueryClient();
  function Wrapper({ children }: { readonly children?: ReactNode }) {
    return (
      <QueryProvider client={client}>
        <ServicesProvider services={services}>{children}</ServicesProvider>
      </QueryProvider>
    );
  }
  /** The staking read a surface shows, read now. */
  async function shownRead(court: bigint): Promise<StakingRead> {
    const result = await readStaking(config, spec.chainId, spec.account, court);
    if (!result.ok) throw new Error(`read failed: ${result.error}`);
    return result.read;
  }
  return { chain, node, config, calls, receipts, clock, services, client, Wrapper, shownRead, ...double };
}
