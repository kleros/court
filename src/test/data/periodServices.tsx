import type { ReactNode } from "react";
import { RpcRequestError, type Hex } from "viem";
import { courtAnswers, disputeAnswers, type DisputeModel } from "../../core/testing/dashboard-fixture.ts";
import { executeRulingData, passPeriodData } from "../../core/testing/decision-fixture.ts";
import type { Answer } from "../../core/testing/rpc-fixture.ts";
import { QueryProvider, ServicesProvider, type CaseSnapshot, type Services } from "../../data/index.ts";
import { A, at, LENGTHS, model, PERIOD_START, world } from "../case/caseWorld.ts";
import { coreWalletDouble, type CoreWalletAnswers } from "../wallet/coreWalletDouble.ts";
import { txHash } from "./stakeServices.tsx";
import { takenAnswers } from "./takenAnswers.ts";

// The document's services over one case whose state the test moves block by block, for a press of Pass Period or Execute
// Ruling. Core runs on the page's clock with its own waits, so the tests use Vitest's timers, set to NOW. Each call
// makes a case of its own, because the presses are kept for the document.

/** Two hours after the case's evidence period began, which is an hour and a second after its end. */
export const NOW = (PERIOD_START + 2 * 3600 + 1) * 1000;

type State = Pick<DisputeModel, "period" | "lastPeriodChange" | "drawsInRound" | "ruled">;

let cases = 1000n;

/** `start`: the case's state, in its evidence period unless it says another. `more`: answers of other contracts. */
export function periodServices(start: Partial<State> = {}, more: readonly Answer[] = [], chainId: 1 | 100 = 1) {
  cases += 1n;
  const disputeId = cases;
  /** What the wallet answers; a transaction request fails until the test sets its answer. */
  const answers: { -readonly [K in keyof CoreWalletAnswers]: CoreWalletAnswers[K] } = {};
  const w = world();
  const chain = {
    block: 0x200n,
    /** How many blocks the node that answers for the latest one is behind. */
    behind: 0n,
    state: { period: 0, lastPeriodChange: BigInt(PERIOD_START), ruled: false, ...start } as State,
    lengths: LENGTHS as readonly [number, number, number, number],
  };
  const past: Answer[] = [];
  const now = () => disputeAnswers(model({ chainId, disputeId, ...chain.state }));
  const refresh = () => {
    w.set(now(), past, courtAnswers(chainId, 2n, true, chain.lengths), takenAnswers(chainId, disputeId), more);
  };
  w.node.latest = () => ({ number: chain.block - chain.behind, timestamp: Math.floor(Date.now() / 1000) });
  refresh();
  /** The next block leaves the case in this state; the blocks before it keep theirs. */
  const moves = (next: Partial<State>) => {
    past.push(...at(chain.block, now()));
    chain.block += 1n;
    chain.state = { ...chain.state, ...next };
    refresh();
  };
  /** A read that names no block, as core's check before a send, gets this earlier state; the page's block keeps its own. */
  const checksBehind = (earlier: Partial<State>) => {
    past.push(...at(chain.block, now()));
    chain.state = { ...chain.state, ...earlier };
    refresh();
  };
  /** The next block passes the case's period. */
  const passes = () => {
    moves({ period: chain.state.period + 1, lastPeriodChange: BigInt(Math.floor(Date.now() / 1000)) });
  };
  /** The transaction is in the latest block. */
  const mined = (hash: Hex, status = "0x1") => {
    w.node.receipts.set(hash, { status, blockNumber: `0x${chain.block.toString(16)}`, logs: [] });
  };
  /** The wallet accepts, and the next block holds the transaction with what `effect` does to the case. */
  const accepts = (effect: () => void = passes, status?: string) => {
    answers.send = async () => {
      effect();
      mined(txHash(1), status);
      return txHash(1);
    };
  };
  /** From now on the contract reverts a call that would pass the case's period or execute its ruling. */
  const refuses = () => {
    w.node.before = ({ data }) => {
      if (data === passPeriodData(disputeId) || data === executeRulingData(disputeId))
        throw new RpcRequestError({ body: {}, url: "", error: { code: 3, message: "execution reverted" } });
    };
  };
  /** Each request for a transaction that the wallet got. */
  const asked: unknown[] = [];
  const double = coreWalletDouble(A, {
    chainId: () => answers.chainId?.() ?? Promise.resolve(chainId),
    sign: (request) => answers.sign?.(request) ?? Promise.reject(new Error("no signature answer")),
    send: (request) => {
      asked.push(request);
      return answers.send?.(request) ?? Promise.reject(new Error("no transaction answer"));
    },
  });
  const services: Services = { ...w.services, wallet: double.wallet };
  function Wrapper({ children }: { readonly children?: ReactNode }) {
    return (
      <QueryProvider client={w.client}>
        <ServicesProvider services={services}>{children}</ServicesProvider>
      </QueryProvider>
    );
  }
  return {
    ...w,
    disputeId,
    subject: { chainId, disputeId } satisfies Pick<CaseSnapshot, "chainId" | "disputeId">,
    chain,
    refresh,
    moves,
    checksBehind,
    passes,
    mined,
    accepts,
    refuses,
    asked,
    answers,
    services,
    Wrapper,
    wallet: double.wallet,
    walletRequests: double.log,
    switchAccount: double.switchAccount,
  };
}
export type PeriodServices = ReturnType<typeof periodServices>;
