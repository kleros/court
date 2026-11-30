// A shipped file in src/ui importing what ui does not use: wagmi, react-router, the data layer, the routing layer.
export { useAccount } from "wagmi";
export { Link } from "react-router";
export { createServices } from "../../data/index.ts";
export const loadRouting = () => import("../../routing/index.ts");
