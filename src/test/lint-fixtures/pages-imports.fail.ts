// A shipped page importing what pages do not use: the shell, wagmi, the UI library itself (pages take it through
// src/ui), and the shell again through import().
export { reportRenderError } from "../../shell/sentry.ts";
export { useAccount } from "wagmi";
export { Card } from "@kleros/ui-components-library";
export const loadFrame = () => import("../../shell/Frame.tsx");
