// A shipped file in src/wallet importing what the wallet layer does not use: TanStack, viem, the data layer.
export { QueryClient } from "@tanstack/react-query";
export { getAddress } from "viem";
export { createServices } from "../../data/index.ts";
export const loadQuery = () => import("@tanstack/react-query");
