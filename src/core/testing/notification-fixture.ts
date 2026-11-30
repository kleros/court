import { keccak256, toBytes, type Address, type Hex } from "viem";
import type { CourtConfig } from "../config.ts";
import { ARBITRABLE } from "./dashboard-fixture.ts";
import { addresses, rpcFixture, word, type Answer } from "./rpc-fixture.ts";

// Test support only (no app code imports it): a fake chain for the notification scan. KlerosLiquid's Draw,
// TokenAndETHShift and AppealDecision logs with block headers at fixed seconds per block, a largest eth_getLogs range
// (larger ranges get -32005), the transactions of the payouts, and eth_call answers (rpc-fixture form, Multicall3
// included). topic0 values and the execute selector are hashed here from the signatures in KlerosLiquid.sol (:132,
// :140, :603) and the Arbitrator it imports, not taken from the code under test; amounts are written as int256 words
// here.

const notificationTopics = {
  Draw: keccak256(toBytes("Draw(address,uint256,uint256,uint256)")),
  TokenAndETHShift: keccak256(toBytes("TokenAndETHShift(address,uint256,int256,int256)")),
  AppealDecision: keccak256(toBytes("AppealDecision(uint256,address)")),
} as const;

const EXECUTE = keccak256(toBytes("execute(uint256,uint256,uint256)")).slice(0, 10);

/** Block 0's time; block n is SECONDS_PER_BLOCK × n later. */
export const T0 = 1_780_000_000;
export const SECONDS_PER_BLOCK = 5;
export const timeOf = (block: number) => T0 + SECONDS_PER_BLOCK * block;
export const DAY_MS = 24 * 60 * 60 * 1000;

const hex = (value: number) => `0x${value.toString(16)}`;
const topic = (value: bigint | Hex) => `0x${word(value)}`;
const int256 = (value: bigint) => (value < 0n ? (1n << 256n) + value : value).toString(16).padStart(64, "0");

export interface FakeLog {
  readonly address: string;
  readonly topics: readonly string[];
  readonly data: string;
  readonly blockNumber: number;
  readonly logIndex: number;
  /** Undefined = the provider leaves the field out. */
  readonly transactionIndex?: number;
  readonly transactionHash: Hex;
  /** Sent with the log instead of its block's time (the chain's `withTimestamps` sends that one). */
  readonly blockTimestamp?: number;
  /** The log's transaction, answered to eth_getTransactionByHash. */
  readonly transaction?: { readonly to: string; readonly input: string };
}

interface Position {
  readonly block: number;
  readonly logIndex?: number;
  readonly txIndex?: number;
  /** Logs of one transaction share it; default one transaction per block and log index. */
  readonly tx?: number;
}

function position(p: Position): Omit<FakeLog, "topics" | "data"> {
  const logIndex = p.logIndex ?? 0;
  return {
    address: addresses[100].klerosLiquid,
    blockNumber: p.block,
    logIndex,
    transactionIndex: p.txIndex ?? 0,
    transactionHash: `0x${word(BigInt(p.tx ?? p.block * 1000 + logIndex) + 0xabcn)}`,
  };
}

export function drawLog(
  p: Position & {
    readonly juror: Address;
    readonly disputeId: bigint;
    readonly round: bigint;
    readonly voteId: bigint;
  },
): FakeLog {
  return {
    ...position(p),
    topics: [notificationTopics.Draw, topic(p.juror), topic(p.disputeId)],
    data: `0x${word(p.round)}${word(p.voteId)}`,
  };
}

/** A payout log of a transaction that calls execute(disputeId, round, 10) (round 0 by default) on KlerosLiquid, or, with
 * `via`, sends that calldata to another contract. */
export function shiftLog(
  p: Position & {
    readonly juror: Address;
    readonly disputeId: bigint;
    readonly round?: bigint;
    readonly via?: Address;
    readonly tokens: bigint;
    readonly eth: bigint;
  },
): FakeLog {
  const at = position(p);
  return {
    ...at,
    topics: [notificationTopics.TokenAndETHShift, topic(p.juror), topic(p.disputeId)],
    data: `0x${int256(p.tokens)}${int256(p.eth)}`,
    transaction: {
      to: p.via ?? at.address,
      input: `${EXECUTE}${word(p.disputeId)}${word(p.round ?? 0n)}${word(10n)}`,
    },
  };
}

export function appealLog(p: Position & { readonly disputeId: bigint }): FakeLog {
  return {
    ...position(p),
    topics: [notificationTopics.AppealDecision, topic(p.disputeId), topic(ARBITRABLE)],
    data: "0x",
  };
}

interface GetLogsCall {
  readonly fromBlock: number;
  readonly toBlock: number;
  readonly topics: readonly (string | null)[];
}

export interface NotificationChain {
  /** The head block. */
  latest: number;
  logs: FakeLog[];
  /** Largest eth_getLogs range answered; a larger one gets a -32005 range error. */
  maxRange?: number;
  /** Logs carry their block's blockTimestamp. */
  withTimestamps?: boolean;
  /** Runs before a getLogs or header request is answered: to hold it, or to abort a signal. */
  before?: (method: string) => Promise<void> | void;
  /** Answers instead of the fake chain (a value) or throws; undefined = the fake chain answers. */
  override?: (method: string, params: readonly unknown[]) => unknown;
}

/** A config for chains 1 and 100 over a fake chain (the same one for both) and the eth_call `answers`. */
export function notificationChain(chain: NotificationChain, answers: readonly Answer[] = []) {
  const getLogs: GetLogsCall[] = [];
  const methods: string[] = [];
  const handle = async ({ method, params }: { chainId: number; method: string; params: readonly unknown[] }) => {
    methods.push(method);
    await chain.before?.(method);
    const override = chain.override?.(method, params);
    if (override !== undefined) return override;
    if (method === "eth_getBlockByNumber") {
      const block = params[0] === "latest" ? chain.latest : Number(params[0]);
      if (block > chain.latest) return null;
      return { number: hex(block), timestamp: hex(timeOf(block)) };
    }
    if (method === "eth_getTransactionByHash") {
      const hash = String(params[0]).toLowerCase();
      const log = chain.logs.find((l) => l.transactionHash.toLowerCase() === hash && l.transaction !== undefined);
      return log === undefined ? null : { hash: log.transactionHash, ...log.transaction };
    }
    if (method === "eth_getLogs") {
      const filter = params[0] as { address: string; topics: (string | null)[]; fromBlock: string; toBlock: string };
      const [from, to] = [Number(filter.fromBlock), Number(filter.toBlock)];
      getLogs.push({ fromBlock: from, toBlock: to, topics: filter.topics });
      if (to - from + 1 > (chain.maxRange ?? Infinity))
        throw Object.assign(new Error("query exceeds max block range"), { code: -32005 });
      return chain.logs
        .filter(
          (log) =>
            log.address.toLowerCase() === filter.address.toLowerCase() &&
            log.blockNumber >= from &&
            log.blockNumber <= to &&
            filter.topics.every((t, i) => t === null || log.topics[i]?.toLowerCase() === t.toLowerCase()),
        )
        .map((log) => ({
          address: log.address,
          topics: log.topics,
          data: log.data,
          blockNumber: hex(log.blockNumber),
          logIndex: hex(log.logIndex),
          ...(log.transactionIndex === undefined ? {} : { transactionIndex: hex(log.transactionIndex) }),
          transactionHash: log.transactionHash,
          blockHash: `0x${word(BigInt(log.blockNumber) + 7n)}`,
          removed: false,
          ...(log.blockTimestamp !== undefined
            ? { blockTimestamp: hex(log.blockTimestamp) }
            : chain.withTimestamps
              ? { blockTimestamp: hex(timeOf(log.blockNumber)) }
              : {}),
        }));
    }
    return undefined;
  };
  const { transport, calls } = rpcFixture(answers, { blockNumber: BigInt(chain.latest), handle });
  const config: CourtConfig = {
    rpcUrls: { 1: "https://rpc.invalid/1", 100: "https://rpc.invalid/100" },
    contracts: addresses,
    transport,
  };
  return { config, calls, getLogs, methods, count: (method: string) => methods.filter((m) => m === method).length };
}
