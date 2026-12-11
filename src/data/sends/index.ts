// The sends of the stake family: the outcome store, its words, the one send hook, the controls' disabled rule, and the
// exhaustive-switch default the stake surfaces share.
export {
  dismissResult,
  useSendingCourts,
  useSendOrigin,
  useSendToasts,
  useUnstakingCourts,
  type SendEntry,
  type SendPhase,
  type SendResult,
  type SendSubject,
  type StakeResultCode,
} from "./outcomes.ts";
export {
  BASE_CHANGED,
  stakeLabel,
  stakeResultWords,
  WALLET_ANSWERED,
  type StakeTone,
  type StakeWords,
  type StakeWordsFormat,
} from "./stakeWords.ts";
export { unreachable } from "./unreachable.ts";
export { OPEN_REQUEST_NOTICE, useSendLock, type SendLock } from "./useSendLock.ts";
export { useStakeSend, type PressStart, type StakePress } from "./useStakeSend.ts";
