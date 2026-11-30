// The chain definition from viem, which any layer may use, statically and lazily.
export { mainnet } from "viem/chains";
export const loadChains = () => import("viem/chains");
