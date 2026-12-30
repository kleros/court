import { act } from "@testing-library/react";
import { vi, type Mock } from "vitest";
import type { CaseFileLoad, CourtChainId, VoteStorage } from "../../core/index.ts";
import { ARBITRABLE, courtAnswers, disputeAnswers, type DisputeModel } from "../../core/testing/dashboard-fixture.ts";
import { logChain, type RawLog } from "../../core/testing/log-fixture.ts";
import { addresses, calldata, fixtureConfig, words, type Answer, type Call } from "../../core/testing/rpc-fixture.ts";
import { createQueryClient } from "../../data/queryClient.tsx";
import { createServices } from "../../data/services.ts";
import { deferred } from "../deferred.ts";
import { coreWalletDouble, type CoreWalletAnswers } from "../wallet/coreWalletDouble.ts";

// A case on a chain the test sets, for the tests of the case page and of its reads: the contracts' answers, the latest
// block and the time, with the document's services over it.

export const A = "0x00000000000000000000000000000000000A11cE";
export const B = "0x0000000000000000000000000000000000000B0b";
export const ZERO = "0x0000000000000000000000000000000000000000";
export const SUBGRAPH = "https://subgraph.invalid";
export const SERVICE = "https://service.invalid";
export const GATEWAY = "https://gateway.invalid";
export const JUSTIFICATIONS = "https://justifications.invalid";

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;

export const CASE = 7n;
/** When the case's evidence period began, in seconds; the tests open it 10 minutes later, at block FIRST. */
export const PERIOD_START = 1_700_000_000;
export const OPENED = PERIOD_START + 600;
export const FIRST = 0x100n;
export const LENGTHS = [3600, 7200, 10_800, 14_400] as const;
/** The end of the evidence period, in ms. */
export const PERIOD_END = (PERIOD_START + LENGTHS[0]) * 1000;

/** A case of three seats, one of them A's, in the General Court's subcourt 2. */
export const model = (changes: Partial<DisputeModel> = {}): DisputeModel => ({
  chainId: 1,
  disputeId: CASE,
  subcourtID: 2n,
  period: 0,
  lastPeriodChange: BigInt(PERIOD_START),
  rounds: [{ seats: [{ account: A }, { account: B }, { account: ARBITRABLE }] }],
  ...changes,
});
export const at = (block: bigint, answers: readonly Answer[]) => answers.map((answer) => ({ ...answer, block }));
export const disputeZeros = (chainId: CourtChainId, id: bigint): Answer => ({
  chainId,
  to: contracts[chainId].klerosLiquid,
  data: calldata("disputes(uint256)", id),
  result: words(0, ZERO, 0, 0, 0, 0, 0, false),
});

export const contracts = {
  ...addresses,
  10200: addresses[100],
  11155111: addresses[1],
};

type RpcRequest = Pick<Call, "chainId" | "method" | "to" | "data"> & {
  /** Of a log read: the topics it asks for. */
  readonly topics?: readonly (string | null)[];
};

/** Whether a request calls this contract function on its own, not in a bundle. */
export const calls = (signature: string, request: RpcRequest) => request.data?.startsWith(calldata(signature)) === true;

interface Block {
  readonly number: bigint | null;
  readonly timestamp: number | null;
}

/** A chain that makes a block every 12 s from OPENED on, seen from a device whose clock is `skew` ms off. */
export const living =
  (skew = 0) =>
  (): Block => {
    const blocks = Math.floor((Date.now() - skew - OPENED * 1000) / 12_000);
    return { number: FIRST + BigInt(blocks), timestamp: OPENED + 12 * blocks };
  };

/** The time of a block, in seconds, on that chain as a device with the right clock sees it. */
const timeOf = (block: bigint) => OPENED + 12 * Number(block - FIRST);

/**
 * The services over a chain the test sets: its answers, its latest block, and what holds or fails a request.
 * `walletAnswers`: what the wallet answers; by default it fails every request. `storage`: the browser's; by default it
 * has none.
 */
export function world(
  answers: readonly Answer[] = [...disputeAnswers(model()), ...courtAnswers(1, 2n, true, LENGTHS)],
  walletAnswers: CoreWalletAnswers = {},
  storage?: VoteStorage,
) {
  const live = [...answers];
  const node = {
    /** The latest block, or an error while the RPC is down. */
    latest: living() as () => Block,
    /** eth_blockNumber's answer; the latest block unless the test sets one. */
    head: undefined as bigint | undefined,
    /** The chain's logs. */
    logs: [] as RawLog[],
    /** The code at every address. */
    code: "0x",
    /** The receipts by transaction hash; the others are not mined yet. */
    receipts: new Map<string, unknown>(),
    /** Runs before each request is answered: a promise holds it, an error fails it. */
    before: undefined as ((call: RpcRequest) => Promise<void> | void) | undefined,
  };
  const { config: fixture, calls: requests } = fixtureConfig(live, {
    get blockNumber() {
      return node.head ?? node.latest().number ?? undefined;
    },
    handle: ({ chainId, method, params }) => {
      if (method === "eth_getLogs") return logChain(node.logs).transport("", chainId)({}).request({ method, params });
      if (method === "eth_getCode") return node.code;
      if (method === "eth_getTransactionReceipt") return node.receipts.get(String(params[0])) ?? null;
      if (method !== "eth_getBlockByNumber") return undefined;
      const asked = params[0] === "latest" ? undefined : BigInt(params[0] as string);
      const { number, timestamp } = asked === undefined ? node.latest() : { number: asked, timestamp: timeOf(asked) };
      return {
        number: number === null ? null : `0x${number.toString(16)}`,
        ...(timestamp === null ? {} : { timestamp: `0x${timestamp.toString(16)}` }),
        hash: `0x${"00".repeat(32)}`,
        transactions: [],
      };
    },
  });
  const transport = fixture.transport as NonNullable<typeof fixture.transport>;
  const config = {
    ...fixture,
    contracts,
    rpcUrls: { ...fixture.rpcUrls, 10200: "https://rpc.invalid/10200", 11155111: "https://rpc.invalid/11155111" },
    displaySubgraphUrls: { 1: SUBGRAPH, 100: SUBGRAPH },
    metaEvidenceUrl: SERVICE,
    ipfsGateway: GATEWAY,
    justificationsUrl: JUSTIFICATIONS,
    transport: ((url, chainId) => {
      const inner = transport(url, chainId);
      return ((parameters) => {
        const built = inner(parameters);
        const request = (async (args: { method: string; params?: unknown }) => {
          const [call] = (args.params ?? []) as [{ to?: string; data?: string; topics?: RpcRequest["topics"] }?];
          await node.before?.({ method: args.method, chainId, to: call?.to, data: call?.data, topics: call?.topics });
          return built.request(args as never);
        }) as typeof built.request;
        return { ...built, request };
      }) as ReturnType<typeof transport>;
    }) as typeof transport,
  };
  const wallet = coreWalletDouble(A, walletAnswers);
  const services = createServices(config, storage, wallet.wallet);
  const client = createQueryClient();
  return {
    node,
    requests,
    /** What the page asked the wallet for. */
    walletRequests: wallet.log,
    services,
    client,
    /** Replaces the chain's answers. */
    set(...next: readonly (readonly Answer[])[]) {
      live.splice(0, live.length, ...next.flat());
    },
    /** The eth_calls of one contract function. */
    sent: (signature: string) => requests.filter((request) => calls(signature, request)),
    /** Every request so far, by method. */
    counts: () => ({
      blocks: requests.filter((request) => request.method === "eth_getBlockByNumber").length,
      heads: requests.filter((request) => request.method === "eth_blockNumber").length,
      eth_calls: requests.filter((request) => request.method === "eth_call").length,
    }),
  };
}

/** Lets `ms` pass, and 50 ms more for what it started: a render, then the reads that render starts, and so on. */
export async function pass(ms: number) {
  const step = (length: number) => act(() => vi.advanceTimersByTimeAsync(length));
  for (let left = ms; left > 0; left -= 5_000) await step(Math.min(left, 5_000));
  for (let n = 0; n < 5; n++) await step(10);
}

/** Holds every call of `read` until the test answers it; an Error fails it. */
export function hold(read: Mock) {
  const held: ReturnType<typeof deferred<unknown>>[] = [];
  read.mockImplementation(() => {
    const next = deferred<unknown>();
    held.push(next);
    return next.promise;
  });
  return {
    count: () => held.length,
    async answer(call: number, value: unknown) {
      if (value instanceof Error) held[call]?.reject(value);
      else held[call]?.resolve(value);
      await pass(0);
    },
  };
}

export const loaded = (changes: Partial<CaseFileLoad> = {}): CaseFileLoad => ({
  status: "verified",
  caseFile: { title: "Case", rulingOptions: { type: "single-select", titles: ["Yes", "No"] } },
  problems: [],
  fromCache: false,
  ignoredLogs: 0,
  ...changes,
});

/** A load of a case file with this title. */
export const titled = (title: unknown, load: Partial<CaseFileLoad> = {}) => loaded({ caseFile: { title }, ...load });
