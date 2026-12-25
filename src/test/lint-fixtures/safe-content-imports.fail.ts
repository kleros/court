// A shipped file in src/safe-content importing what safe content does not use: wagmi, react-router, the data layer, ui,
// the routing layer.
export { useAccount } from "wagmi";
export { Link } from "react-router";
export { createServices } from "../../data/index.ts";
export { Button } from "../../ui/index.ts";
export const loadRouting = () => import("../../routing/index.ts");
