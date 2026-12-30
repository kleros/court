import { executeRulingData, passPeriodData } from "../../core/testing/decision-fixture.ts";
import { addresses, type Answer } from "../../core/testing/rpc-fixture.ts";

/** The chain takes a call of passPeriod and of executeRuling for this case; neither returns anything. */
export const takenAnswers = (chainId: 1 | 100, disputeId: bigint): Answer[] =>
  [passPeriodData(disputeId), executeRulingData(disputeId)].map((data) => ({
    chainId,
    to: addresses[chainId].klerosLiquid,
    data,
    result: "0x",
  }));
