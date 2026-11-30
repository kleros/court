// A shipped file outside src/data reaching into its modules, statically and lazily.
export { createServices } from "../../data/services.ts";
export const loadClock = () => import("../../data/chainClock.ts");
