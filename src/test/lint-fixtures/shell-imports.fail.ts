// A shipped file in src/shell importing what the shell does not use: App.tsx, React DOM, AppRoutes.tsx, TanStack.
export { App } from "../../App.tsx";
export { createRoot } from "react-dom/client";
export { AppRoutes } from "../../AppRoutes.tsx";
export const loadQuery = () => import("@tanstack/react-query");
