import { getAddress, type Hex } from "viem";
import { createCaseFileSession, writeCachedEntry } from "../../core/binding.ts";
import { loadCaseFile } from "../../core/casefile.ts";
import { REVIEWED_SCRIPTS } from "../../core/dynamic-script-manifest.ts";
import type { CaseFileLoad, CourtConfig } from "../../core/index.ts";
import { ARBITRABLE } from "../../core/testing/dashboard-fixture.ts";
import { fakeClock, memoryStorage, serveHttp } from "../../core/testing/http-fixture.ts";
import {
  disputeLog,
  logChain,
  metaEvidenceLog,
  type LogFilterSent,
  type RawLog,
} from "../../core/testing/log-fixture.ts";
import {
  callData,
  questionLog,
  realityTopics,
  selectors,
  templateLog,
  uintResult,
  type Text,
} from "../../core/testing/reality-fixture.ts";
import { addresses } from "../../core/testing/rpc-fixture.ts";
import { GATEWAY, SERVICE } from "./caseWorld.ts";

// What core's own loadCaseFile gives for a case file and a chain, so the page's tests draw real results. The load's
// clock jumps, so a retry window ends at once.

const CASE_URI = "/ipfs/Qmd1TMEbtic3TSonu5dfqa5k3aSrjxRGY8oJH3ruGgazRB/case.json";
const KLEROS_LIQUID = addresses[1].klerosLiquid;

const [LISTED_SCRIPT] = REVIEWED_SCRIPTS;
/** The link of a script on the reviewed list. No test runs it. */
export const SCRIPT_LINK = `/ipfs/${LISTED_SCRIPT?.path}`;

/**
 * Mainnet disputes core knows the Reality.eth question of, by the chain of the question: the dispute's contract, its
 * question's place and its template's.
 */
const KNOWN = {
  1: {
    disputeId: 929n,
    arbitrable: getAddress("0xf72cfd1b34a91a64f9a98537fe63fbab7530adca"),
    reality: "0x5b7dd1e86623548af054a4985f7fc8ccbb554e2c" as Hex,
    questionId: "0xc586f8529d1de6c1f468aef06ba992c2e4e947fb69a73da12cd2b63ad192ee29" as Hex,
    questionBlock: 13381702,
    templateId: 10,
    templateBlock: 13200000,
  },
  8453: {
    disputeId: 1668n,
    arbitrable: getAddress("0xf0b37feda6cdf5f78b37e1fbccc24969059f2044"),
    reality: "0x2f39f464d16402ca3d8527da89617b73de2f60e8" as Hex,
    questionId: "0xd6cca6c5f12455e74f63a58e1094c8f347563cf9158cd59f68797915db45e568" as Hex,
    questionBlock: 36911653,
    templateId: 0,
    templateBlock: 26260675,
  },
};
/** The key of the answer "Answered Too Soon". */
export const TOO_SOON = "0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF";

interface RealCase {
  /** The body the file server answers for the case file; none: every download fails. */
  readonly file?: unknown;
  /** The case is about this Reality.eth question. */
  readonly question?: {
    readonly template: string;
    readonly text: Text;
    /** The template the question's log names; the known one by default. */
    readonly templateId?: number;
    /** The chain of the question; Mainnet by default. */
    readonly chainId?: keyof typeof KNOWN;
  };
  /** The error of a log read. */
  readonly fail?: (filter: LogFilterSent) => Error | undefined;
  /** The chain has none of the case's logs. */
  readonly unknown?: boolean;
}

function logsOf({ question, unknown = false }: RealCase): RawLog[] {
  const { disputeId, arbitrable } = place(question);
  const known = KNOWN[question?.chainId ?? 1];
  const binding = { emitter: arbitrable, metaEvidenceId: 0n };
  return [
    ...(unknown
      ? []
      : [
          metaEvidenceLog({ ...binding, uri: CASE_URI, block: 100, logIndex: 0 }),
          disputeLog({
            ...binding,
            arbitrator: KLEROS_LIQUID,
            disputeId,
            evidenceGroupId: 5n,
            block: 200,
            logIndex: 1,
          }),
        ]),
    ...(question === undefined
      ? []
      : [
          questionLog({
            reality: known.reality,
            block: known.questionBlock,
            questionId: known.questionId,
            templateId: question.templateId ?? known.templateId,
            question: question.text,
          }),
          templateLog({
            reality: known.reality,
            block: known.templateBlock,
            templateId: known.templateId,
            template: question.template,
          }),
        ]),
  ];
}

const place = (question: RealCase["question"]) =>
  question === undefined ? { disputeId: 7n, arbitrable: ARBITRABLE } : KNOWN[question.chainId ?? 1];

/** Core's result for `real`. Replaces fetch while it runs, so the caller stubs its own after it. */
export async function realLoad(real: RealCase, storage = memoryStorage(), ruled = false): Promise<CaseFileLoad> {
  const { disputeId, arbitrable } = place(real.question);
  const chain = logChain(logsOf(real), {
    answers: ([1, 8453] as const).map((chainId) => ({
      chainId,
      to: KNOWN[chainId].reality,
      data: callData(selectors.templates, KNOWN[chainId].templateId),
      result: uintResult(KNOWN[chainId].templateBlock),
    })),
    fail: (_index, filter) => real.fail?.(filter),
  });
  const config: CourtConfig = {
    rpcUrls: { 1: "https://rpc.invalid/1", 8453: "https://rpc.invalid/8453" },
    contracts: addresses,
    ipfsGateway: GATEWAY,
    metaEvidenceUrl: SERVICE,
    transport: chain.transport,
  };
  serveHttp({
    service: { url: SERVICE, answer: () => ({ body: { metaEvidenceUri: CASE_URI } }) },
    files: {
      [`${GATEWAY}${CASE_URI}`]: "file" in real ? { body: real.file } : "network error",
      [`${GATEWAY}${SCRIPT_LINK}`]: "network error",
    },
  });
  return loadCaseFile(config, createCaseFileSession({ clock: fakeClock(), storage }), {
    chainId: 1,
    disputeId,
    dispute: { arbitrated: arbitrable, ruled },
    context: "page",
    runScript: () => Promise.resolve({ ok: false, duplicateKeys: false }),
  });
}

/** Core's result for a closed case whose script ran on an earlier visit and set `question` as its `realityQuestion`. */
export async function scriptedLoad(file: object, question: object): Promise<CaseFileLoad> {
  const storage = memoryStorage();
  const transactionHash = `0x${"11".repeat(32)}` as const;
  writeCachedEntry(createCaseFileSession({ storage }), 1, 7n, {
    status: "verified",
    pointer: CASE_URI,
    facts: {
      arbitrated: ARBITRABLE,
      arbitrator: KLEROS_LIQUID,
      disputeLog: { blockNumber: 200n, logIndex: 1, transactionHash, metaEvidenceId: 0n, evidenceGroupId: 5n },
      metaEvidence: { blockNumber: 100n, logIndex: 0, transactionHash, uri: CASE_URI },
      metaEvidenceCandidates: 1,
    },
    file: { ...file, dynamicScriptURI: SCRIPT_LINK, realityQuestion: question },
    scriptSha256: LISTED_SCRIPT?.sha256,
  });
  return realLoad({}, storage, true);
}

/** Fails the read of the question's log, whatever the binding reads do. */
export const questionReadFails = (filter: LogFilterSent) =>
  filter.topics?.[0] === realityTopics.question ? new Error("internal error") : undefined;
