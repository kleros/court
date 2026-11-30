import { keccak256, parseAbi, toBytes, zeroAddress, type Abi, type AbiFunction, type Address, type Hex } from "viem";
import type { Family } from "./appeal-families.ts";
import {
  addressTopic,
  callFunction,
  callRaw,
  decodeAnswer,
  findAllLogs,
  findLogs,
  getStorage,
  uintTopic,
  UnreadableError,
  type Rpc,
} from "./appeal-rpc.ts";

/**
 * The funding of a dispute's last round, read only after execution and only when the applied ruling differs from the
 * court's: master's 13 funding readers (src/temp/appeal-display-reads.js:77-368, origin/master 6df637a) with master's
 * checks per reader. Each returns the rulings fully funded in the round the arbitrable's rule() used; a failed check is
 * unreadable (`unexpected` with master's name for it), never "nobody funded". Function fragments are master's
 * human-readable ones, copied verbatim and parsed with viem; outputs are read by position. Every call is at the latest
 * block.
 *
 * Exports (internal; not re-exported by core/index.ts):
 * - FUNDING_READERS, FundingInput, FundingReader: core/appeal-reads.ts readExecutedRuling (decision box 06.12).
 * - FUNDING_FRAGMENTS: the fragment test (selectors against master's, as ethers computes them).
 * - pohV2Slots: the PoH v2 slot test.
 */

export interface FundingInput {
  readonly rpc: Rpc;
  /** disputes(id).arbitrated, lowercase. */
  readonly arbitrable: Address;
  /** KlerosLiquid (xKlerosLiquid on Gnosis), lowercase. */
  readonly arbitrator: Address;
  readonly disputeId: bigint;
  /** getDispute(id).votesLengths.length − 1. */
  readonly lastRound: bigint;
  /** A block of the arbitrable's Ruling log (the first one). */
  readonly executionBlock: number;
}

export type FundingReader = (input: FundingInput) => Promise<bigint[]>;

const TOPICS = {
  RulingFunded: keccak256(toBytes("RulingFunded(uint256,uint256,uint256)")),
  AppealPossible: keccak256(toBytes("AppealPossible(uint256,address)")),
  Dispute: keccak256(toBytes("Dispute(address,uint256,uint256,uint256)")),
};

/** Requests or challenges walked back from the newest to find the dispute's (master's MAX_WALK). */
const MAX_WALK = 16;

function check(condition: boolean, what: string): void {
  if (!condition) throw new UnreadableError("unexpected", what);
}

const sameAddress = (a: unknown, b: string) => typeof a === "string" && a.toLowerCase() === b.toLowerCase();
const isZero = (hex: unknown) => typeof hex === "string" && /^0x0*$/.test(hex);

function uint(value: unknown, what: string): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isSafeInteger(value)) return BigInt(value);
  throw new UnreadableError("unexpected", what);
}

/** A count used as a loop bound: above 2^53 − 1 it is unreadable. */
function count(value: unknown, what: string): number {
  const number = uint(value, what);
  check(number <= BigInt(Number.MAX_SAFE_INTEGER), what);
  return Number(number);
}

function flags(value: unknown, what: string): readonly boolean[] {
  if (!Array.isArray(value) || !value.every((flag) => typeof flag === "boolean"))
    throw new UnreadableError("unexpected", what);
  return value as boolean[];
}

function text(value: unknown, what: string): string {
  if (typeof value !== "string") throw new UnreadableError("unexpected", what);
  return value;
}

function fn(abi: Abi, name: string): AbiFunction {
  const found = abi.find((item): item is AbiFunction => item.type === "function" && item.name === name);
  if (found === undefined) throw new Error(`No ${name} in the reader ABI`);
  return found;
}

/** Calls the view functions of `abi` at `address`: contract(rpc, address, abi)("name", ...args). */
const contract =
  (rpc: Rpc, address: Address, abi: Abi) =>
  (name: string, ...args: unknown[]): Promise<readonly unknown[]> =>
    callFunction(rpc, address, fn(abi, name), args);

// ---------------------------------------------------------------------------------------------------------------
// Shapes

/** hasPaid of a two-sided contract, where side 1 is ruling 1 and side 2 is ruling 2. Both sides funded would have
 * raised an appeal, so it is unexpected, as is side 0. */
function fundedSides(hasPaid: readonly boolean[]): bigint[] {
  check(!hasPaid[0] && !(hasPaid[1] && hasPaid[2]), "funded sides");
  return [1n, 2n].filter((side) => hasPaid[Number(side)] === true);
}

function sideFundedRulings(side: bigint): bigint[] {
  check(side === 0n || side === 1n || side === 2n, "funded side");
  return side === 0n ? [] : [side];
}

// ---------------------------------------------------------------------------------------------------------------
// Fragments (verbatim)

const requestFragments = (key: string, extra = "") => [
  `function getRequestInfo(${key}, uint256) view returns (bool disputed, uint256 disputeID, uint256, bool, address[3], uint256 numberOfRounds, uint8, address arbitrator, bytes${extra})`,
  `function getRoundInfo(${key}, uint256, uint256) view returns (bool, uint256[3], bool[3] hasPaid, uint256)`,
];

export const FUNDING_FRAGMENTS = {
  t2crTokens: [
    "function arbitratorDisputeIDToTokenID(address, uint256) view returns (bytes32)",
    "function getTokenInfo(bytes32) view returns (string, string, address, string, uint8, uint256 numberOfRequests)",
    ...requestFragments("bytes32"),
  ],
  t2crBadges: [
    "function arbitratorDisputeIDToAddress(address, uint256) view returns (address)",
    "function getAddressInfo(address) view returns (uint8, uint256 numberOfRequests)",
    ...requestFragments("address"),
  ],
  curateClassic: [
    "function arbitratorDisputeIDToItem(address, uint256) view returns (bytes32)",
    "function getItemInfo(bytes32) view returns (bytes, uint8, uint256 numberOfRequests)",
    ...requestFragments("bytes32", ", uint256"),
  ],
  curateLight: [
    "function arbitratorDisputeIDToItemID(address, uint256) view returns (bytes32)",
    "function getItemInfo(bytes32) view returns (uint8, uint256 numberOfRequests, uint256)",
    ...requestFragments("bytes32", ", uint256"),
  ],
  curatePermanent: [
    "function arbitrator() view returns (address)",
    "function disputeIDToItemID(uint256) view returns (bytes32)",
    "function items(bytes32) view returns (uint8 status, uint128, uint120 challengeCount, address, uint48, uint48, uint256)",
    "function challenges(bytes32, uint256) view returns (uint80, uint8, uint8 roundCount, address, uint256, uint256 disputeID)",
    "function rounds(bytes32, uint256, uint256) view returns (uint8 sideFunded, uint256)",
  ],
  linguo: [
    "function arbitrator() view returns (address)",
    "function disputeIDtoTaskID(uint256) view returns (uint256)",
    "function tasks(uint256) view returns (uint256, uint256, uint256, uint8 status, uint256, address, uint256, uint256, uint256 disputeID, uint256 ruling)",
    "function getNumberOfRounds(uint256) view returns (uint256)",
    "function getRoundInfo(uint256, uint256) view returns (uint256[3], bool[3] hasPaid, uint256)",
  ],
  pohV1: [
    "function arbitratorDisputeIDToDisputeData(address, uint256) view returns (uint96 challengeID, address submissionID)",
    "function getSubmissionInfo(address) view returns (uint8, uint64, uint64, bool, bool, uint256 numberOfRequests)",
    "function getRequestInfo(address, uint256) view returns (bool, bool, bool, uint8, uint16, uint16 lastChallengeID, uint16 arbitratorDataID, address, address, uint8)",
    "function getChallengeInfo(address, uint256, uint256) view returns (uint16 lastRoundID, address, uint256 disputeID, uint8, uint64)",
    "function getRoundInfo(address, uint256, uint256, uint256) view returns (bool, uint256[3], uint8 sideFunded, uint256)",
    "function arbitratorDataList(uint256) view returns (address arbitrator, uint96, bytes)",
  ],
  pohV2: [
    "function disputeIdToData(address, uint256) view returns (uint96 requestId, uint96 challengeId, bytes20 humanityId)",
    "function arbitratorDataHistory(uint256) view returns (uint96, address arbitrator, bytes)",
  ],
  disputeResolver: [
    "function externalIDtoLocalID(uint256) view returns (uint256)",
    "function disputes(uint256) view returns (bytes, bool isRuled, uint256, uint256 disputeIDOnArbitratorSide)",
  ],
  realitySingleChain: [
    "function externalIDtoLocalID(uint256) view returns (uint256)",
    "function arbitrationRequests(uint256) view returns (uint8 status, address, uint256 disputeID, uint256)",
  ],
  realityCrossChain: [
    "function disputeIDToDisputeDetails(uint256) view returns (uint256 arbitrationID, address requester)",
    "function arbitrationRequests(uint256, address) view returns (uint8, uint248, uint256 disputeID, uint256)",
    "function getNumberOfRounds(uint256) view returns (uint256)",
    "function getRoundInfo(uint256, uint256) view returns (uint256[], uint256, uint256[] fundedAnswers)",
  ],
  governor: [
    "function sessions(uint256) view returns (uint256, uint256 disputeID, uint256, uint8 status, uint256)",
    "function getSessionRoundsNumber(uint256) view returns (uint256)",
    "function getRoundInfo(uint256, uint256) view returns (uint256[], bool[] hasPaid, uint256, uint256)",
  ],
  binaryProxy: [
    "function arbitrator() view returns (address)",
    "function externalIDtoLocalID(uint256) view returns (uint256)",
    "function disputes(uint256) view returns (bytes, bool isRuled, uint8, uint256 disputeIDOnArbitratorSide)",
    "function crowdfundingStatus(uint256, address) view returns (uint256[3], bool[3] hasPaid, uint256, uint256[3])",
  ],
} as const satisfies Partial<Record<Family, readonly string[]>>;

const ABIS = Object.fromEntries(
  Object.entries(FUNDING_FRAGMENTS).map(([family, fragments]) => [family, parseAbi(fragments as readonly string[])]),
) as Record<keyof typeof FUNDING_FRAGMENTS, Abi>;

// ---------------------------------------------------------------------------------------------------------------
// T2CR and Curate classic/light: dispute -> item -> the one disputed request of this dispute -> its last round.

/** `countAt`: the position of numberOfRequests in the item getter's outputs. */
const readCurateRequest =
  (abi: Abi, itemOf: string, itemInfo: string, countAt: number): FundingReader =>
  async ({ rpc, arbitrable, arbitrator, disputeId }) => {
    const curate = contract(rpc, arbitrable, abi);
    const [item] = await curate(itemOf, arbitrator, disputeId);
    check(!isZero(item), "item");
    const requests = count((await curate(itemInfo, item))[countAt], "requests");
    const matches: { r: number; rounds: bigint }[] = [];
    for (let r = requests - 1; r >= Math.max(0, requests - MAX_WALK); r--) {
      const request = await curate("getRequestInfo", item, BigInt(r));
      if (request[0] === true && request[1] === disputeId && sameAddress(request[7], arbitrator))
        matches.push({ r, rounds: uint(request[5], "rounds") });
    }
    check(matches.length === 1, "request");
    const [{ r, rounds }] = matches as [{ r: number; rounds: bigint }];
    check(rounds >= 2n, "rounds"); // Round 0 holds the deposits, never appeal funding.
    return fundedSides(flags((await curate("getRoundInfo", item, BigInt(r), rounds - 1n))[2], "hasPaid"));
  };

const readCuratePermanent: FundingReader = async ({ rpc, arbitrable, arbitrator, disputeId }) => {
  const curate = contract(rpc, arbitrable, ABIS.curatePermanent);
  check(sameAddress((await curate("arbitrator"))[0], arbitrator), "arbitrator");
  const [item] = await curate("disputeIDToItemID", disputeId);
  check(!isZero(item), "item");
  const itemInfo = await curate("items", item);
  check(uint(itemInfo[0], "item status") <= 3n, "item status");
  const challenges = count(itemInfo[2], "challenges");
  const matches: { c: number; rounds: bigint }[] = [];
  for (let c = challenges - 1; c >= Math.max(0, challenges - MAX_WALK); c--) {
    const challenge = await curate("challenges", item, BigInt(c));
    if (challenge[5] === disputeId) matches.push({ c, rounds: uint(challenge[2], "rounds") });
  }
  check(matches.length === 1, "challenge");
  const [{ c, rounds }] = matches as [{ c: number; rounds: bigint }];
  check(rounds >= 2n, "rounds");
  return sideFundedRulings(uint((await curate("rounds", item, BigInt(c), rounds - 1n))[0], "funded side"));
};

const readLinguo: FundingReader = async ({ rpc, arbitrable, arbitrator, disputeId }) => {
  const linguo = contract(rpc, arbitrable, ABIS.linguo);
  check(sameAddress((await linguo("arbitrator"))[0], arbitrator), "arbitrator");
  const [task] = await linguo("disputeIDtoTaskID", disputeId);
  const taskInfo = await linguo("tasks", task);
  const status = uint(taskInfo[3], "task");
  check(taskInfo[8] === disputeId && (status === 3n || status === 4n) && uint(taskInfo[9], "task") <= 2n, "task");
  const rounds = uint((await linguo("getNumberOfRounds", task))[0], "rounds");
  check(rounds >= 1n && rounds <= 64n, "rounds");
  return fundedSides(flags((await linguo("getRoundInfo", task, rounds - 1n))[1], "hasPaid"));
};

// rule() used the submission's newest request at the time, and newer requests can follow, so the requests are walked
// back from the newest to the first one holding this dispute.
const readPohV1: FundingReader = async ({ rpc, arbitrable, arbitrator, disputeId }) => {
  const poh = contract(rpc, arbitrable, ABIS.pohV1);
  const [challengeIdValue, submissionId] = await poh("arbitratorDisputeIDToDisputeData", arbitrator, disputeId);
  const challengeId = uint(challengeIdValue, "challenge");
  check(!isZero(submissionId), "submission");
  const requests = count((await poh("getSubmissionInfo", submissionId))[5], "requests");
  let match: { r: number; request: readonly unknown[]; challenge: readonly unknown[] } | undefined;
  for (let r = requests - 1; r >= Math.max(0, requests - MAX_WALK) && !match; r--) {
    const request = await poh("getRequestInfo", submissionId, BigInt(r));
    if (!(challengeId < uint(request[5], "request"))) continue;
    const challenge = await poh("getChallengeInfo", submissionId, BigInt(r), challengeId);
    if (challenge[2] === disputeId) match = { r, request, challenge };
  }
  if (match === undefined) throw new UnreadableError("unexpected", "request");
  const { r, request, challenge } = match;
  check(sameAddress((await poh("arbitratorDataList", uint(request[6], "request")))[0], arbitrator), "arbitrator");
  const lastRoundId = uint(challenge[0], "rounds");
  check(lastRoundId >= 1n, "rounds"); // Round 0 holds the challenger's deposit.
  const round = await poh("getRoundInfo", submissionId, BigInt(r), challengeId, lastRoundId);
  return sideFundedRulings(uint(round[2], "funded side"));
};

// PoH v2 has no getter for a challenge's rounds, so they are read from the proxy's storage, laid out as in the
// implementation recognised (line numbers: its source on Gnosis, 0x85b88e38…): humanityData is at slot 61 (:199), a
// Request takes 4 slots and holds its challenges mapping at +3 (:96-110), a Challenge holds its rounds mapping at +2
// (:124-130), and the first slot of a Round holds only sideFunded (:117-122).
const hashWords = (...words: bigint[]): bigint =>
  BigInt(keccak256(`0x${words.map((word) => word.toString(16).padStart(64, "0")).join("")}` as Hex));

export const pohV2Slots = {
  humanity: (humanityId: string) => hashWords(BigInt(humanityId.padEnd(66, "0")), 61n),
  request: (humanity: bigint, requestId: bigint) => hashWords(humanity + 3n) + requestId * 4n,
  challenge: (request: bigint, challengeId: bigint) => hashWords(challengeId, request + 3n),
  round: (challenge: bigint, roundId: bigint) => hashWords(roundId, challenge + 2n),
};

const readPohV2: FundingReader = async ({ rpc, arbitrable, arbitrator, disputeId }) => {
  const poh = contract(rpc, arbitrable, ABIS.pohV2);
  const storage = (slot: bigint) => getStorage(rpc, arbitrable, slot);
  const data = await poh("disputeIdToData", arbitrator, disputeId);
  const requestId = uint(data[0], "request");
  const challengeId = uint(data[1], "challenge");
  const humanityId = text(data[2], "humanity");
  check(!isZero(humanityId), "humanity");
  const humanity = pohV2Slots.humanity(humanityId);
  check(requestId < (await storage(humanity + 3n)), "request");

  // Request slot 0, from the low end: status at byte 1, arbitratorDataId at bytes 4-5, lastChallengeId at bytes 6-7.
  const request = pohV2Slots.request(humanity, requestId);
  const requestWord = await storage(request);
  check(((requestWord >> 8n) & 0xffn) <= 3n && challengeId < ((requestWord >> 48n) & 0xffffn), "request");
  const [, requestArbitrator] = await poh("arbitratorDataHistory", (requestWord >> 32n) & 0xffffn);
  check(sameAddress(requestArbitrator, arbitrator), "arbitrator");

  // Challenge slot 0: lastRoundId at bytes 0-1, ruling at byte 2, challenger at bytes 3-22, then zeros.
  const challenge = pohV2Slots.challenge(request, challengeId);
  const challengeWord = await storage(challenge);
  const lastRoundId = challengeWord & 0xffffn;
  check(
    lastRoundId >= 1n &&
      ((challengeWord >> 16n) & 0xffn) <= 2n &&
      ((challengeWord >> 24n) & ((1n << 160n) - 1n)) !== 0n &&
      challengeWord >> 184n === 0n,
    "challenge",
  );
  check((await storage(challenge + 1n)) === disputeId, "challenge dispute");
  return sideFundedRulings(await storage(pohV2Slots.round(challenge, lastRoundId)));
};

// These contracts only log their funding: the RulingFunded logs of the last round, which can only be emitted during
// its appeal period, from its AppealPossible log to the execution period (`executionBlock` is one of its blocks).
async function readRulingFunded(input: FundingInput, localId: bigint): Promise<bigint[]> {
  const { rpc, arbitrable, arbitrator, disputeId, lastRound, executionBlock } = input;
  // findLogs stops at the newest window with a match, which holds the last AppealPossible log.
  const appealFilter = { address: arbitrator, topics: [TOPICS.AppealPossible, uintTopic(disputeId)] };
  const appealPeriods = await findLogs(rpc, appealFilter, 0, executionBlock);
  check(appealPeriods.length > 0, "appeal period");
  const from = Math.max(...appealPeriods.map((log) => log.blockNumber));
  const filter = { address: arbitrable, topics: [TOPICS.RulingFunded, uintTopic(localId), uintTopic(lastRound)] };
  const logs = await findAllLogs(rpc, filter, from, executionBlock);
  const funded: bigint[] = [];
  for (const log of logs) {
    const topic = log.topics[3];
    check(typeof topic === "string" && /^0x[0-9a-fA-F]{64}$/.test(topic), "funding log");
    const ruling = BigInt(topic as string);
    if (!funded.includes(ruling)) funded.push(ruling);
  }
  return funded;
}

const readDisputeResolver: FundingReader = async (input) => {
  const proxy = contract(input.rpc, input.arbitrable, ABIS.disputeResolver);
  const localId = uint((await proxy("externalIDtoLocalID", input.disputeId))[0], "dispute");
  const dispute = await proxy("disputes", localId);
  check(dispute[1] === true && dispute[3] === input.disputeId, "dispute");
  return readRulingFunded(input, localId);
};

const readRealitySingleChain: FundingReader = async (input) => {
  const proxy = contract(input.rpc, input.arbitrable, ABIS.realitySingleChain);
  const localId = uint((await proxy("externalIDtoLocalID", input.disputeId))[0], "request");
  const request = await proxy("arbitrationRequests", localId);
  const status = uint(request[0], "request");
  check(request[2] === input.disputeId && (status === 2n || status === 3n), "request");
  return readRulingFunded(input, localId);
};

const readRealityCrossChain: FundingReader = async ({ rpc, arbitrable, disputeId, lastRound }) => {
  const proxy = contract(rpc, arbitrable, ABIS.realityCrossChain);
  const [arbitrationId, requester] = await proxy("disputeIDToDisputeDetails", disputeId);
  check(!isZero(requester), "requester");
  check((await proxy("arbitrationRequests", arbitrationId, requester))[2] === disputeId, "request");
  const rounds = uint((await proxy("getNumberOfRounds", arbitrationId))[0], "rounds");
  check(rounds - 1n === lastRound, "rounds");
  const fundedAnswers = (await proxy("getRoundInfo", arbitrationId, lastRound))[2];
  if (!Array.isArray(fundedAnswers)) throw new UnreadableError("unexpected", "funded answers");
  return fundedAnswers.map((answer) => uint(answer, "funded answers"));
};

// The dispute's session is the evidence group of the governor's Dispute log; list i is ruling i + 1.
const readGovernor: FundingReader = async ({ rpc, arbitrable, arbitrator, disputeId, lastRound, executionBlock }) => {
  const governor = contract(rpc, arbitrable, ABIS.governor);
  const filter = { address: arbitrable, topics: [TOPICS.Dispute, addressTopic(arbitrator), uintTopic(disputeId)] };
  const logs = await findLogs(rpc, filter, 0, executionBlock);
  check(logs.length === 1, "Dispute event");
  const data = (logs[0] as { data: unknown }).data;
  check(typeof data === "string" && /^0x[0-9a-fA-F]{128,}$/.test(data), "Dispute event");
  const session = BigInt(`0x${(data as string).slice(66, 130)}`); // Data: metaEvidenceID, evidenceGroupID.
  const sessionInfo = await governor("sessions", session);
  check(sessionInfo[1] === disputeId && uint(sessionInfo[3], "session") === 2n, "session");
  const rounds = uint((await governor("getSessionRoundsNumber", session))[0], "rounds");
  check(rounds - 1n === lastRound, "rounds");
  const hasPaid = flags((await governor("getRoundInfo", session, lastRound))[1], "hasPaid");
  return hasPaid.flatMap((paid, list) => (paid ? [BigInt(list + 1)] : []));
};

const readBinaryProxy: FundingReader = async ({ rpc, arbitrable, arbitrator, disputeId }) => {
  const proxy = contract(rpc, arbitrable, ABIS.binaryProxy);
  check(sameAddress((await proxy("arbitrator"))[0], arbitrator), "arbitrator");
  const localId = uint((await proxy("externalIDtoLocalID", disputeId))[0], "dispute");
  const dispute = await proxy("disputes", localId);
  check(dispute[1] === true && dispute[3] === disputeId, "dispute");
  // The status of the last round, which must be exactly 10 words.
  const crowdfundingStatus = fn(ABIS.binaryProxy, "crowdfundingStatus");
  const status = await callRaw(rpc, arbitrable, crowdfundingStatus, [localId, zeroAddress]);
  check(typeof status === "string" && status.length === 2 + 2 * 320, "crowdfunding status");
  return fundedSides(flags(decodeAnswer(crowdfundingStatus, status)[1], "hasPaid"));
};

// The 2019 BinaryArbitrableProxy has no reader: none of its disputes was won by default, and one of its three contracts
// has no funding getter.
export const FUNDING_READERS: Partial<Record<Family, FundingReader>> = {
  t2crTokens: readCurateRequest(ABIS.t2crTokens, "arbitratorDisputeIDToTokenID", "getTokenInfo", 5),
  t2crBadges: readCurateRequest(ABIS.t2crBadges, "arbitratorDisputeIDToAddress", "getAddressInfo", 1),
  curateClassic: readCurateRequest(ABIS.curateClassic, "arbitratorDisputeIDToItem", "getItemInfo", 2),
  curateLight: readCurateRequest(ABIS.curateLight, "arbitratorDisputeIDToItemID", "getItemInfo", 1),
  curatePermanent: readCuratePermanent,
  linguo: readLinguo,
  pohV1: readPohV1,
  pohV2: readPohV2,
  disputeResolver: readDisputeResolver,
  realitySingleChain: readRealitySingleChain,
  realityCrossChain: readRealityCrossChain,
  governor: readGovernor,
  binaryProxy: readBinaryProxy,
};
