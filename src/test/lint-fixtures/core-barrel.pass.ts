// The same export through the core barrel, statically and lazily.
export { DEFAULT_IPFS_GATEWAY } from "../../core/index.ts";
export const loadCore = () => import("../../core/index.ts");
