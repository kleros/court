import type { ReactNode } from "react";
import type { Hex } from "viem";
import { vi } from "vitest";
import { createVoteSession, DERIVED_KEY_MESSAGE, type VoteStorage } from "../../core/index.ts";
import { justificationOracle } from "../../core/testing/justification-oracle.ts";
import { fixtureConfig } from "../../core/testing/rpc-fixture.ts";
import { fakeClock, memoryStorage, voteChain, type SeatSpec } from "../../core/testing/vote-fixture.ts";
import {
  createQueryClient,
  createServices,
  QueryProvider,
  ServicesProvider,
  type CaseSnapshot,
  type Services,
} from "../../data/index.ts";
import { coreWalletDouble, type CoreWalletAnswers } from "../wallet/coreWalletDouble.ts";

// The document's services over an open vote on Ethereum Mainnet in which the juror holds two seats, as the data layer's
// vote hooks get them. Each call makes a case of its own, because the outcomes are kept per case for the document.
// Core's vote session runs on a fake clock: the wait between two reads ends by itself, and the ones for the wallet and
// for the justification service on clock.fireLong().

/** How often the send hook reads its press's phase. */
const PROGRESS_MS = 250;

export const VOTER = justificationOracle.account;
/** 20 counted characters or more. */
export const TEXT = "The evidence shows it was delivered.";
/** Storage that already holds the key for justifications, so that a press asks for no signature. */
export const KEY_STORED = { [justificationOracle.derivedKeyStorageKey]: justificationOracle.derivedSecret };

const SEATS: readonly SeatSpec[] = [
  { voteID: 0, account: VOTER },
  { voteID: 2, account: VOTER },
];

/** The justification service's answer: a status, a refusal's body, an error, or none until core stops waiting. */
type Saved = number | { readonly status: number; readonly error: string } | "no connection" | "no answer";

/** The wallet signs both messages for a justification, unless the test sets its answers. */
const signs = async ({ message }: { readonly message: string }) =>
  message === DERIVED_KEY_MESSAGE
    ? justificationOracle.derivedSecret
    : justificationOracle.registration.confirmSignature;

let cases = 0n;

/** `storage`: the browser's; undefined = none. */
export function voteServices(
  { storage }: { readonly storage: VoteStorage | undefined } = { storage: memoryStorage(KEY_STORED) },
) {
  cases += 1n;
  const disputeId = cases;
  /** What the wallet answers; a transaction request fails until the test sets its answer. */
  const answers: { -readonly [K in keyof CoreWalletAnswers]: CoreWalletAnswers[K] } = { sign: signs };
  const chain = voteChain({
    chainId: 1,
    disputeId,
    period: 2,
    subcourtID: 2n,
    hiddenVotes: false,
    numberOfChoices: 3n,
    votesLengths: [3n],
    seats: [...SEATS],
    other: "0x0000000000000000000000000000000000000b0b",
  });
  const node = {
    block: 0x100n,
    /** Receipts by hash; none = not mined yet. */
    receipts: new Map<string, unknown>(),
    /** Runs before each read of the votes is answered: a promise holds it, an error fails it. */
    before: undefined as (() => Promise<void> | void) | undefined,
  };
  const { config: fixture, calls } = fixtureConfig(chain.answers, {
    get blockNumber() {
      return node.block;
    },
    handle: ({ method, params }) =>
      method === "eth_getTransactionReceipt" ? (node.receipts.get(String(params[0])) ?? null) : undefined,
  });
  const transport = fixture.transport as NonNullable<typeof fixture.transport>;
  const config = {
    ...fixture,
    justificationsUrl: justificationOracle.meta.justificationsUrl,
    transport: ((url, chainId) => {
      const inner = transport(url, chainId);
      return ((parameters) => {
        const built = inner(parameters);
        const request = (async (args: { method: string }) => {
          if (args.method === "eth_blockNumber") await node.before?.();
          return built.request(args as never);
        }) as typeof built.request;
        return { ...built, request };
      }) as ReturnType<typeof transport>;
    }) as typeof transport,
  };
  /** The justifications sent to the service, and its answers in order; the last one repeats. */
  const service = { posts: [] as string[], saves: [200] as Saved[] };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: RequestInit) => {
      if (String(input) !== `${justificationOracle.meta.justificationsUrl}/put-justification`)
        throw new Error("unexpected request");
      service.posts.push(String(init?.body));
      const saved = service.saves[Math.min(service.posts.length, service.saves.length) - 1];
      if (saved === "no connection") throw new TypeError("Failed to fetch");
      if (saved === "no answer" || saved === undefined) {
        setTimeout(() => clock.fireLong(), 0);
        return new Promise<Response>(() => undefined);
      }
      if (typeof saved === "number") return new Response("{}", { status: saved });
      return new Response(JSON.stringify({ error: saved.error }), { status: saved.status });
    }),
  );
  const fake = fakeClock();
  const ticks = new Set<() => void>();
  const clock = {
    ...fake,
    sleep: (ms: number, signal?: AbortSignal) =>
      ms === PROGRESS_MS ? new Promise<void>((resolve) => ticks.add(resolve)) : fake.sleep(ms, signal),
    /** The press's phase is read again; it is read at no other time but its start and core's chain read. */
    tick() {
      for (const resolve of [...ticks]) resolve();
      ticks.clear();
    },
  };
  const vote = createVoteSession({ storage, clock });
  const double = coreWalletDouble(VOTER, answers);
  const services: Services = { ...createServices(config, storage, double.wallet), vote };
  const client = createQueryClient();
  /** The case as its page shows it, in the Voting period of its first round. */
  const snapshot = {
    chainId: 1,
    disputeId,
    blockNumber: node.block,
    dispute: { period: 2, lastPeriodChange: 1_700_000_000n },
  } as CaseSnapshot;
  function Wrapper({ children }: { readonly children?: ReactNode }) {
    return (
      <QueryProvider client={client}>
        <ServicesProvider services={services}>{children}</ServicesProvider>
      </QueryProvider>
    );
  }
  /** The juror's seats hold a vote with this ruling from the next block on. */
  const castAll = (ruling: bigint) => {
    node.block += 1n;
    for (const { voteID } of SEATS) chain.seat(voteID, { voted: true, choice: ruling });
  };
  return {
    disputeId,
    chain,
    answers,
    node,
    config,
    calls,
    service,
    storage,
    clock,
    services,
    client,
    snapshot,
    Wrapper,
    castAll,
    ...double,
  };
}

export const REVERTED = { status: "0x0" };
export const voteHash = (n: number): Hex => `0x${n.toString(16).padStart(64, "0")}`;
