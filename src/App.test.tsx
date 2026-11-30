import { act, render, screen } from "@testing-library/react";
import { StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import { createQueryClient } from "./data/index.ts";
import { boot } from "./shell/boot.ts";
import { createThemeStore } from "./shell/theme.ts";
import { readOnlyWallet } from "./wallet/index.ts";

let mounted: Root | undefined;

afterEach(() => {
  act(() => {
    mounted?.unmount();
  });
  mounted = undefined;
  window.history.replaceState(null, "", "/");
  document.body.innerHTML = "";
});

function renderApp() {
  render(
    <App
      theme={createThemeStore(window, undefined)}
      wallet={readOnlyWallet()}
      storage={undefined}
      queryClient={createQueryClient()}
    />,
  );
}

describe("App", () => {
  it("opened at / without a wallet shows the frame and Home on Ethereum Mainnet", async () => {
    renderApp();
    expect(await screen.findByRole("heading", { level: 1, name: "Home" })).toBeTruthy();
    expect(screen.getByRole("main").textContent).toContain("Ethereum Mainnet");
    expect(window.location.pathname).toBe("/1/");
    const brand = screen.getByRole("link", { name: "Kleros Court home" });
    expect(brand.getAttribute("href")).toBe("/1/");
    expect(screen.getAllByRole("banner")).toHaveLength(1);
    expect(screen.getAllByRole("main")).toHaveLength(1);
    expect(screen.getAllByRole("contentinfo")).toHaveLength(1);
    // The page's title is the one h1; the frame names the court in its brand link only.
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
  });

  it("booted under StrictMode, which mounts the app twice, uses the one QueryClient the boot made, with its defaults", async () => {
    const created = vi.fn(createQueryClient);
    document.body.innerHTML = '<div id="root"></div>';
    boot(window, {
      initSentry: () => undefined,
      browserStorage: () => undefined,
      createTheme: (storage) => createThemeStore(window, storage),
      createWallet: () => readOnlyWallet(),
      createQueryClient: created,
      render: (root, app) => {
        mounted = createRoot(root);
        act(() => {
          mounted?.render(
            <StrictMode>
              <App {...app} />
            </StrictMode>,
          );
        });
      },
    });
    expect(await screen.findByRole("heading", { name: "Home" })).toBeTruthy();
    expect(created).toHaveBeenCalledTimes(1);
    expect(created.mock.results[0]?.value.getDefaultOptions()).toEqual({
      queries: { retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false },
    });
  });
});
