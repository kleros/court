// A shipped file in src/widgets importing what widgets do not use: a page, the shell, TanStack, atlas, and the UI
// library, which widgets take through src/ui.
export { CourtsPage } from "../../pages/courts/index.ts";
export { boot } from "../../shell/boot.ts";
export { useQuery } from "@tanstack/react-query";
export const loadAtlas = () => import("../../atlas/index.ts");
export { Button } from "@kleros/ui-components-library";
