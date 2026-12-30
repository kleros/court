import { createNotificationSession } from "../../core/notifications.ts";
import { fakeClock, memoryStorage } from "../../core/testing/appeal-fixture.ts";
import { courtAnswers, disputeAnswers, type DisputeModel } from "../../core/testing/dashboard-fixture.ts";
import {
  drawLog,
  notificationChain,
  shiftLog,
  timeOf,
  type FakeLog,
  type NotificationChain,
} from "../../core/testing/notification-fixture.ts";
import { deferred } from "../deferred.ts";
import { TEST_ACCOUNT } from "../wallet/testWallet.ts";

// The test account's notifications on a fake Gnosis Chain, read by core's own session.

export const HEAD = 400_000;
/** Every load reads the 64 newest blocks again; an event of this block or below is read once. */
export const SETTLED = HEAD - 64;
/** An old enough block that its rows are not listed, inside the blocks the account's seats are read from. */
export const LONG_AGO = 100_000;

/** A payout of `disputeId`'s first round, or, with `via`, of a transaction sent to another contract. */
export const payout = (disputeId: bigint, block: number, via?: `0x${string}`) =>
  shiftLog({ juror: TEST_ACCOUNT, disputeId, tokens: 5n * 10n ** 18n, eth: 0n, block, tx: block, via });

/** This many payouts, newest first: of case 1 in the block SETTLED, of case 2 ten blocks before, and so on. */
export const payouts = (count: number) =>
  Array.from({ length: count }, (_, index) => payout(BigInt(index + 1), SETTLED - 10 * index));

/** The account's draw in the first round of `disputeId`. */
export const draw = (disputeId: bigint, block: number) =>
  drawLog({ juror: TEST_ACCOUNT, disputeId, round: 0n, voteId: 0n, block, tx: block });

/** A case in its voting period with one round and one seat, the account's, not voted. */
export const dispute = (disputeId: bigint): DisputeModel => ({
  chainId: 100,
  disputeId,
  period: 2,
  rounds: [{ seats: [{ account: TEST_ACCOUNT }] }],
});

interface Options {
  readonly disputes?: readonly DisputeModel[];
  readonly maxRange?: number;
  readonly storage?: ReturnType<typeof memoryStorage>;
}

export function notificationWorld(logs: readonly FakeLog[], { disputes = [], maxRange, storage }: Options = {}) {
  const chain: NotificationChain = { latest: HEAD, logs: [...logs], maxRange };
  const answers = [...courtAnswers(100, 0n, false, [0, 0, 0, 0]), ...disputes.flatMap(disputeAnswers)];
  const { config } = notificationChain(chain, answers);
  return {
    chain,
    session: createNotificationSession(config, {
      storage: storage ?? memoryStorage(),
      clock: fakeClock(timeOf(HEAD) * 1000),
    }),
    /** The log reads from here on fail, those below `block` only when it is given, until this is called with false. */
    fail(is: boolean, below = Infinity) {
      chain.override = !is
        ? undefined
        : (method, params) => {
            if (method !== "eth_getLogs") return undefined;
            const { toBlock } = params[0] as { toBlock: string };
            if (Number(toBlock) < below) throw Object.assign(new Error("down"), { code: -32603 });
            return undefined;
          };
    },
    /** Holds every log read from here on until `release`. */
    hold() {
      const gate = deferred<undefined>();
      chain.before = async (method) => {
        if (method === "eth_getLogs") await gate.promise;
      };
      return {
        release() {
          chain.before = undefined;
          gate.resolve(undefined);
        },
      };
    },
  };
}
