import { toFunctionSelector, type Hex } from "viem";
import type { VoteStorage } from "../vote-secrets.ts";
import type { VoteClock, VoteWallet } from "../vote.ts";
import { addresses, calldata, word, words, type Answer, type Word } from "./rpc-fixture.ts";

// Test support only (no app code imports it): a chain whose vote state tests can change between reads, Web Storage,
// a clock and a wallet that record what they are asked. Calldata is written word by word from the contract source,
// never with the ABI under test.

/** A Web Storage stand-in with key enumeration; `failWrites` makes setItem throw (a full or blocked storage). */
export function memoryStorage(initial: Record<string, string> = {}, options: { failWrites?: boolean } = {}) {
  const items = new Map(Object.entries(initial));
  const writes: { key: string; value: string }[] = [];
  const storage: VoteStorage & { items: Map<string, string>; writes: typeof writes } = {
    items,
    writes,
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => {
      if (options.failWrites) throw new Error("QuotaExceededError");
      writes.push({ key, value });
      items.set(key, value);
    },
    removeItem: (key) => {
      items.delete(key);
    },
    get length() {
      return items.size;
    },
    key: (index) => [...items.keys()][index] ?? null,
  };
  return storage;
}

/**
 * Virtual time: a sleep of at most `autoFireMs` fires one macrotask later and advances `now` by its length; a longer
 * one (the default wallet timeout) fires only when the test calls fireLong(). An aborted sleep does not advance `now`.
 */
export function fakeClock(
  start = 1_000_000,
  autoFireMs = 5_000,
): VoteClock & { elapsed: () => number; fireLong: () => void } {
  let now = start;
  const long = new Set<() => void>();
  return {
    now: () => now,
    elapsed: () => now - start,
    fireLong: () => {
      for (const fire of [...long]) fire();
    },
    sleep: (ms, signal) =>
      new Promise<void>((resolve) => {
        const fire = () => {
          long.delete(fire);
          if (!signal?.aborted) now += ms;
          resolve();
        };
        const timer = ms <= autoFireMs ? setTimeout(fire, 0) : undefined;
        if (timer === undefined) long.add(fire);
        signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          long.delete(fire);
          resolve();
        });
      }),
  };
}

export type WalletLog =
  | { readonly method: "signMessage"; readonly account: string; readonly message: string }
  | { readonly method: "getChainId" }
  | {
      readonly method: "sendTransaction";
      readonly account: string;
      readonly chainId: number;
      readonly to: string;
      readonly data: Hex;
      /** Logged only when the request carries a value. */
      readonly value?: bigint;
    };

/** A wallet whose answers the test sets; every request is logged in order. */
export function recordingWallet(
  account: string,
  answers: {
    sign?: (message: string) => Promise<unknown>;
    chainId?: () => Promise<unknown>;
    send?: (data: Hex) => Promise<unknown>;
  },
) {
  const log: WalletLog[] = [];
  const wallet: VoteWallet = {
    account,
    signMessage: async ({ account: from, message }) => {
      log.push({ method: "signMessage", account: from, message });
      if (!answers.sign) throw new Error("no signature answer");
      return answers.sign(message);
    },
    getChainId: async () => {
      log.push({ method: "getChainId" });
      return answers.chainId ? answers.chainId() : 1;
    },
    sendTransaction: async ({ account: from, chainId, to, data, value }) => {
      log.push({
        method: "sendTransaction",
        account: from,
        chainId,
        to,
        data,
        ...(value === undefined ? {} : { value }),
      });
      if (!answers.send) throw new Error("no transaction answer");
      return answers.send(data);
    },
  };
  return { wallet, log };
}

/** An EIP-1193 "user rejected" error as wallets throw it. */
export function rejection(): Error {
  return Object.assign(new Error("User rejected the request."), { code: 4001 });
}

/** castCommit(uint256 _disputeID, uint256[] _voteIDs, bytes32 _commit): head (id, offset 0x60, commit), then ids. */
export function castCommitData(disputeId: bigint, voteIDs: readonly bigint[], commit: Hex): Hex {
  const selector = toFunctionSelector("castCommit(uint256,uint256[],bytes32)");
  return `${selector}${word(disputeId)}${word(0x60)}${word(commit)}${word(voteIDs.length)}${voteIDs.map(word).join("")}`;
}

/** castVote(uint256 _disputeID, uint256[] _voteIDs, uint256 _choice, uint256 _salt): head (id, offset 0x80, choice,
 * salt), then ids. */
export function castVoteData(disputeId: bigint, voteIDs: readonly bigint[], choice: bigint, salt: bigint): Hex {
  const selector = toFunctionSelector("castVote(uint256,uint256[],uint256,uint256)");
  return `${selector}${word(disputeId)}${word(0x80)}${word(choice)}${word(salt)}${word(voteIDs.length)}${voteIDs.map(word).join("")}`;
}

export interface SeatSpec {
  readonly voteID: number;
  readonly account: Hex;
  readonly commit?: Hex;
  readonly choice?: bigint;
  readonly voted?: boolean;
}

export interface ChainSpec {
  readonly chainId: 1 | 100;
  readonly disputeId: bigint;
  period: number;
  subcourtID: bigint;
  hiddenVotes: boolean;
  numberOfChoices: bigint;
  /** Seats per round; the last entry is the current round. */
  votesLengths: bigint[];
  drawsInRound?: bigint;
  /** The current round's seats that are drawn; every other seat holds `other`. */
  seats: SeatSpec[];
  /** The account of every seat not listed. */
  other: Hex;
}

/** Head of offsets, then each uint[] as length + items. */
function uintArrays(...arrays: readonly (readonly Word[])[]): Word[] {
  const head: Word[] = [];
  const tail: Word[] = [];
  let offset = 32 * arrays.length;
  for (const array of arrays) {
    head.push(offset);
    tail.push(array.length, ...array);
    offset += 32 * (1 + array.length);
  }
  return [...head, ...tail];
}

const ZERO = `0x${"00".repeat(32)}` as Hex;

/**
 * The reads readVoteState sends for a dispute (disputes, getDispute, courts, getVote of every current-round seat),
 * answered from `spec`. `answers` is one array kept up to date: change `spec` (or a seat) and call `refresh()`.
 */
export function voteChain(spec: ChainSpec) {
  const answers: Answer[] = [];
  const to = addresses[spec.chainId].klerosLiquid;
  const refresh = () => {
    const round = spec.votesLengths.length - 1;
    const size = Number(spec.votesLengths[round] ?? 0n);
    const list: Answer[] = [
      {
        chainId: spec.chainId,
        to,
        data: calldata("disputes(uint256)", spec.disputeId),
        result: words(
          spec.subcourtID,
          "0x00000000000000000000000000000000000ab1e0",
          spec.numberOfChoices,
          spec.period,
          1_700_000_000,
          spec.drawsInRound ?? BigInt(size),
          0,
          false,
        ),
      },
      {
        chainId: spec.chainId,
        to,
        data: calldata("getDispute(uint256)", spec.disputeId),
        result: words(
          ...uintArrays(
            spec.votesLengths,
            spec.votesLengths.map(() => 10n ** 18n),
            spec.votesLengths.map(() => 0n),
            spec.votesLengths.map(() => 0n),
            spec.votesLengths.map(() => 0n),
            spec.votesLengths.map(() => 0n),
          ),
        ),
      },
      {
        chainId: spec.chainId,
        to,
        data: calldata("courts(uint256)", spec.subcourtID),
        result: words(0, spec.hiddenVotes, 0, 0, 0, 0),
      },
    ];
    for (let voteID = 0; voteID < size; voteID++) {
      const seat = spec.seats.find((candidate) => candidate.voteID === voteID);
      list.push({
        chainId: spec.chainId,
        to,
        data: calldata("getVote(uint256,uint256,uint256)", spec.disputeId, round, voteID),
        result: words(seat?.account ?? spec.other, seat?.commit ?? ZERO, seat?.choice ?? 0n, seat?.voted ?? false),
      });
    }
    answers.length = 0;
    answers.push(...list);
  };
  refresh();
  const seat = (voteID: number, patch: Partial<SeatSpec>) => {
    spec.seats = spec.seats.map((candidate) => (candidate.voteID === voteID ? { ...candidate, ...patch } : candidate));
    refresh();
  };
  return { spec, answers, refresh, seat };
}
