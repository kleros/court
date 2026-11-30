// A shipped file outside src/core reaching into a core module, statically and lazily.
export { DEFAULT_IPFS_GATEWAY } from "../../core/ipfs.ts";
export const loadIpfs = () => import("../../core/ipfs.ts");
