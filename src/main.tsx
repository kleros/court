import { QueryClient } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@kleros/ui-components-library/style.css";
import "./index.css";
import { App } from "./App.tsx";
import { browserStorage } from "./data/index.ts";
import { boot } from "./shell/boot.ts";
import { createWallet } from "./wallet/index.ts";

boot(window, {
  browserStorage,
  createWallet,
  createQueryClient: () => new QueryClient(),
  render: (root, app) =>
    createRoot(root).render(
      <StrictMode>
        <App {...app} />
      </StrictMode>,
    ),
});
