// A shipped file in src/routing importing what routing does not use: wagmi, the shell, the data layer, the pages.
export { useAccount } from "wagmi";
export { boot } from "../../shell/boot.ts";
export { createServices } from "../../data/index.ts";
export const loadRoutes = () => import("../../AppRoutes.tsx");
