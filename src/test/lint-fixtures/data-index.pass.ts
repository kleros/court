// The same through the data layer's index, statically and lazily.
export { createServices } from "../../data/index.ts";
export const loadData = () => import("../../data/index.ts");
