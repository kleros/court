import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@kleros/ui-components-library/style.css";
import "./index.css";
import { App } from "./App.tsx";
import { browserStorage, createAppServices, createQueryClient } from "./data/index.ts";
import { boot } from "./shell/boot.ts";
import { initSentry } from "./shell/sentry.ts";
import { createThemeStore } from "./shell/theme.ts";
import { createWallet } from "./wallet/index.ts";

boot(window, {
  initSentry,
  browserStorage,
  createTheme: (storage) => createThemeStore(window, storage),
  createWallet,
  createServices: createAppServices,
  createQueryClient,
  render: (root, app) =>
    createRoot(root).render(
      <StrictMode>
        <App {...app} />
      </StrictMode>,
    ),
});
