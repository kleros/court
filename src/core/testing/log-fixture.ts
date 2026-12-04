import { custom, keccak256, toBytes, type Hex, type Transport } from "viem";
import { stringResult, word, type Answer } from "./rpc-fixture.ts";

// Test support only (no app code imports it). A chain of raw ERC-1497 logs behind a viem `custom` transport with no
// retry settings of its own, so every request the code under test sends is counted here as it reaches the transport.
// topic0 values are hashed here from the event signatures written from kleros/erc-792 contracts/erc-1497/IEvidence.sol
// (:22, :31-36, :45-50), not taken from the code under test.

export const topic0 = {
  Dispute: keccak256(toBytes("Dispute(address,uint256,uint256,uint256)")),
  MetaEvidence: keccak256(toBytes("MetaEvidence(uint256,string)")),
  Evidence: keccak256(toBytes("Evidence(address,uint256,address,string)")),
} as const;

export const ZERO_TOPIC = `0x${"00".repeat(32)}`;

export interface RawLog {
  readonly address: string;
  readonly topics: readonly string[];
  readonly data: string;
  readonly blockNumber: string | null;
  readonly logIndex: string | null;
  readonly transactionHash: string;
  readonly blockHash: string;
  readonly transactionIndex: string;
  readonly removed: boolean;
}

const hex = (value: number | bigint) => `0x${value.toString(16)}`;
const topic = (value: bigint | number | Hex) => `0x${word(value)}`;

function raw(address: string, topics: string[], data: string, block: number, logIndex: number): RawLog {
  return {
    address,
    topics,
    data,
    blockNumber: hex(block),
    logIndex: hex(logIndex),
    transactionHash: `0x${word(BigInt(block) * 1000n + BigInt(logIndex))}`,
    blockHash: `0x${word(BigInt(block) + 7n)}`,
    transactionIndex: "0x0",
    removed: false,
  };
}

/** Dispute(arbitrator indexed, disputeID indexed, metaEvidenceID, evidenceGroupID) emitted by `emitter`. */
export function disputeLog(p: {
  emitter: string;
  arbitrator: string;
  disputeId: bigint;
  metaEvidenceId: bigint;
  evidenceGroupId: bigint;
  block: number;
  logIndex: number;
}): RawLog {
  return raw(
    p.emitter,
    [topic0.Dispute, topic(p.arbitrator as Hex), topic(p.disputeId)],
    `0x${word(p.metaEvidenceId)}${word(p.evidenceGroupId)}`,
    p.block,
    p.logIndex,
  );
}

/** MetaEvidence(metaEvidenceID indexed, evidence) emitted by `emitter`. */
export function metaEvidenceLog(p: {
  emitter: string;
  metaEvidenceId: bigint;
  uri: string;
  block: number;
  logIndex: number;
}): RawLog {
  return raw(p.emitter, [topic0.MetaEvidence, topic(p.metaEvidenceId)], stringResult(p.uri), p.block, p.logIndex);
}

/** Evidence(arbitrator indexed, evidenceGroupID indexed, party indexed, evidence) emitted by `emitter`. */
export function evidenceLog(p: {
  emitter: string;
  arbitrator: string;
  evidenceGroupId: bigint;
  party: string;
  uri: string;
  block: number;
  logIndex: number;
}): RawLog {
  return raw(
    p.emitter,
    [topic0.Evidence, topic(p.arbitrator as Hex), topic(p.evidenceGroupId), topic(p.party as Hex)],
    stringResult(p.uri),
    p.block,
    p.logIndex,
  );
}

export interface LogFilterSent {
  readonly address?: string;
  readonly topics?: readonly (string | null)[];
  readonly fromBlock?: string;
  readonly toBlock?: string;
}

export interface WireRequest {
  readonly chainId: number;
  readonly method: string;
  readonly filter?: LogFilterSent;
}

export interface ChainOptions {
  /** eth_call answers (rpc-fixture form). */
  readonly answers?: readonly Answer[];
  /** Returns an error to throw for this eth_getLogs request (its 0-based index among eth_getLogs), or undefined. */
  readonly fail?: (index: number, filter: LogFilterSent) => unknown;
  /** Extra logs a provider returns whatever the filter (to exercise the local check). */
  readonly extra?: (filter: LogFilterSent) => readonly unknown[];
  /** Holds each eth_getLogs answer until this resolves (to measure requests in flight or order loads). */
  readonly hold?: (filter: LogFilterSent) => Promise<void>;
}

/** A transport factory for CourtConfig.transport over `logs`, recording every request it receives. */
export function logChain(logs: readonly RawLog[], options: ChainOptions = {}) {
  const requests: WireRequest[] = [];
  let getLogsIndex = 0;
  let inFlight = 0;
  let maxInFlight = 0;
  const transport = (_url: string, chainId: number): Transport =>
    custom({
      async request({ method, params }: { method: string; params?: unknown }) {
        if (method === "eth_getLogs") {
          const [filter] = (params ?? []) as [LogFilterSent];
          requests.push({ chainId, method, filter });
          const index = getLogsIndex++;
          inFlight++;
          maxInFlight = Math.max(maxInFlight, inFlight);
          try {
            if (options.hold) await options.hold(filter);
            const error = options.fail?.(index, filter);
            if (error !== undefined) throw error;
            return [...logs.filter((log) => matches(log, filter)), ...(options.extra?.(filter) ?? [])];
          } finally {
            inFlight--;
          }
        }
        if (method === "eth_call") {
          const [tx] = (params ?? []) as [{ to?: string; data?: string }];
          requests.push({ chainId, method });
          const answer = options.answers?.find(
            (a) => a.chainId === chainId && a.to.toLowerCase() === tx.to?.toLowerCase() && a.data === tx.data,
          );
          if (answer === undefined) throw new Error(`fixture: no answer for ${tx.to} ${tx.data}`);
          return answer.result;
        }
        requests.push({ chainId, method });
        throw new Error(`fixture: unexpected ${method}`);
      },
    });
  return {
    transport,
    requests,
    count: (method: string) => requests.filter((request) => request.method === method).length,
    maxInFlight: () => maxInFlight,
  };
}

function blockOf(value: string | undefined, fallback: bigint): bigint {
  if (value === undefined || value === "latest") return fallback;
  if (value === "earliest") return 0n;
  return BigInt(value);
}

function matches(log: RawLog, filter: LogFilterSent): boolean {
  if (filter.address !== undefined && log.address.toLowerCase() !== filter.address.toLowerCase()) return false;
  const block = BigInt(log.blockNumber ?? "0x0");
  if (block < blockOf(filter.fromBlock, 0n) || block > blockOf(filter.toBlock, 2n ** 64n)) return false;
  return (filter.topics ?? []).every(
    (wanted, i) => wanted === null || log.topics[i]?.toLowerCase() === wanted.toLowerCase(),
  );
}

/** Errors as providers send them (JSON-RPC error objects). */
export const providerErrors = {
  throttled: () => Object.assign(new Error("Too Many Requests: rate limit exceeded"), { code: 429 }),
  range: () => Object.assign(new Error("query returned more than 10000 results"), { code: -32005 }),
  failed: () => Object.assign(new Error("internal error"), { code: -32603 }),
};
