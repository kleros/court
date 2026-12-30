import {
  ARBITRABLE,
  disputeAnswers,
  SOME_COMMIT,
  type DisputeModel,
  type SeatModel,
} from "../../core/testing/dashboard-fixture.ts";
import { disputeLog, metaEvidenceLog, type RawLog } from "../../core/testing/log-fixture.ts";
import { addresses, calldata, words, type Answer } from "../../core/testing/rpc-fixture.ts";
import { A, B, CASE, FIRST, model } from "./caseWorld.ts";

// The case of the world after its votes: how the jurors voted, the court's ruling, and the ruling its contract applied.

const { klerosLiquid } = addresses[1];

/**
 * A round of three seats, or of as many as `choices` has, the first of which voted for `choices`, each with its commit,
 * as in a court with hidden votes.
 */
export const voted = (...choices: readonly bigint[]) => ({
  seats: Array.from({ length: Math.max(3, choices.length) }, (_, seat): SeatModel => {
    const choice = choices[seat];
    const account = [A, B, ARBITRABLE][seat % 3] as `0x${string}`;
    return choice === undefined ? { account } : { account, commit: SOME_COMMIT, voted: true, choice };
  }),
});

export const rulingAnswer = (ruling: bigint): Answer => ({
  chainId: 1,
  to: klerosLiquid,
  data: calldata("currentRuling(uint256)", CASE),
  result: words(ruling),
});

/** The case in the appeal period with this ruling, after one round in which two seats voted for it. */
export const ruled = (ruling: bigint, changes: Partial<DisputeModel> = {}): Answer[] => [
  ...disputeAnswers(model({ period: 3, rounds: [voted(ruling, ruling)], ...changes })),
  rulingAnswer(ruling),
];

/** The block the case was created in. */
export const CREATED = 200;
/** What a loaded case file says about the case's creation. */
export const BINDING = {
  arbitrated: ARBITRABLE,
  arbitrator: klerosLiquid,
  disputeLog: {
    blockNumber: BigInt(CREATED),
    logIndex: 1,
    transactionHash: words(1),
    metaEvidenceId: 0n,
    evidenceGroupId: 5n,
  },
  metaEvidence: {
    blockNumber: 100n,
    logIndex: 0,
    transactionHash: words(2),
    uri: `/ipfs/Qm${"c".repeat(44)}/case.json`,
  },
  metaEvidenceCandidates: 1,
} as const;

const creation = disputeLog({
  emitter: ARBITRABLE,
  arbitrator: klerosLiquid,
  disputeId: CASE,
  metaEvidenceId: 0n,
  evidenceGroupId: 5n,
  block: CREATED,
  logIndex: 1,
});
/** The logs of the case's creation. */
export const created: readonly RawLog[] = [
  metaEvidenceLog({ emitter: ARBITRABLE, metaEvidenceId: 0n, uri: BINDING.metaEvidence.uri, block: 100, logIndex: 0 }),
  creation,
];

/** The log of the ruling the case's contract applied, a minute before the page opened. */
export const appliedLog = (ruling: bigint): RawLog => ({
  ...creation,
  topics: [
    "0x394027a5fa6e098a1191094d1719d6929b9abc535fcc0c8f448d6a4e75622276",
    words(klerosLiquid) as `0x${string}`,
    words(CASE) as `0x${string}`,
  ],
  data: words(ruling),
  blockNumber: `0x${(FIRST - 5n).toString(16)}`,
});
