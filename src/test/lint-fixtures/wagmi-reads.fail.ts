// A shipped file outside the wallet adapter using wagmi reads: a hook and two actions, and the actions loaded lazily.
export { usePublicClient } from "wagmi";
export { readContract } from "wagmi/actions";
export { getBalance } from "@wagmi/core";
export const loadActions = () => import("wagmi/actions");
