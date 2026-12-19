// A shipped file in src/data importing what the data layer does not use: wagmi, React DOM, the app root, viem.
export { createConfig } from "wagmi";
export { createRoot } from "react-dom/client";
export { App } from "../../App.tsx";
export const loadViem = () => import("viem");
