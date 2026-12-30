// A shipped file in src/atlas importing what it does not use: the shell, a page, routing, TanStack, and the UI library,
// which atlas takes through src/ui.
export { boot } from "../../shell/boot.ts";
export { CourtsPage } from "../../pages/courts/index.ts";
export { paths } from "../../routing/index.ts";
export { Button } from "@kleros/ui-components-library";
export const loadQuery = () => import("@tanstack/react-query");
