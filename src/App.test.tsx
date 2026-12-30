import { act, render, screen } from "@testing-library/react";
import { StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import { createAppServices, createQueryClient } from "./data/index.ts";
import { courtConfig } from "./env.ts";
import { boot } from "./shell/boot.ts";
import { createThemeStore } from "./shell/theme.ts";
import { stubOfflineFetch } from "./test/wallet/appKitEnvironment.ts";
import { readOnlyWallet } from "./wallet/index.ts";

/** Every `services` the app's ServicesProvider was given, so a test sees what the screens get. */
const provided = vi.hoisted(() => [] as unknown[]);

vi.mock("./data/ServicesProvider.tsx", async (importOriginal) => {
  const original = await importOriginal<typeof import("./data/ServicesProvider.tsx")>();
  return {
    ...original,
    ServicesProvider: (props: Parameters<typeof original.ServicesProvider>[0]) => {
      provided.push(props.services);
      return original.ServicesProvider(props);
    },
  };
});

let mounted: Root | undefined;

beforeEach(() => {
  stubOfflineFetch();
});
afterEach(() => {
  act(() => {
    mounted?.unmount();
  });
  mounted = undefined;
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
  document.body.innerHTML = "";
});

function renderApp() {
  const wallet = readOnlyWallet();
  render(
    <App
      theme={createThemeStore(window, undefined)}
      wallet={wallet}
      storage={undefined}
      services={createAppServices(wallet, undefined)}
      queryClient={createQueryClient()}
    />,
  );
}

describe("App", () => {
  it("opened at / without a wallet shows the frame and Home on Ethereum Mainnet", async () => {
    renderApp();
    expect(await screen.findByRole("heading", { level: 1, name: "My Dashboard" })).toBeTruthy();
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

  it("booted under StrictMode, which mounts the app twice, uses the one QueryClient and the one set of core sessions the boot made", async () => {
    provided.length = 0;
    const created = vi.fn(createQueryClient);
    const services = vi.fn(createAppServices);
    const rendered: unknown[] = [];
    document.body.innerHTML = '<div id="root"></div>';
    boot(window, {
      initSentry: () => undefined,
      browserStorage: () => undefined,
      createTheme: (storage) => createThemeStore(window, storage),
      createWallet: () => readOnlyWallet(),
      createServices: services,
      createQueryClient: created,
      render: (root, app) => {
        rendered.push(app.services);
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
    expect(await screen.findByRole("heading", { name: "My Dashboard" })).toBeTruthy();
    expect(created).toHaveBeenCalledTimes(1);
    expect(created.mock.results[0]?.value.getDefaultOptions()).toEqual({
      queries: { retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false },
    });
    expect(services).toHaveBeenCalledTimes(1);
    const booted = services.mock.results[0]?.value;
    expect(rendered).toHaveLength(1);
    expect(rendered[0]).toBe(booted);
    expect(booted?.config).toBe(courtConfig);
    // Every render of the app, StrictMode's second one included, gives the screens the boot's object itself.
    expect(provided.length).toBeGreaterThan(0);
    for (const given of provided) expect(given).toBe(booted);
  });
});
