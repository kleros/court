import { act, render, screen } from "@testing-library/react";
import { useEffect, type ComponentType } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { EmailConfirmationOutcome, EmailConfirmationParams } from "../core/index.ts";
import type { AppRoutingProps, EmailConfirmationPageProps } from "./index.ts";

// One confirmation per document lives in a module, so each test is a new document: fresh modules, imported after the
// link is captured, as boot does.

const ADDRESS = "0x00000000000000000000000000000000000A11cE";
const TOKEN = "sentinel-token-5c1d";
const LINK = `#/settings/email-confirmation?address=${ADDRESS}&token=${TOKEN}`;

type RoutingModule = typeof import("./index.ts");
type HelperModule = typeof import("../test/routing/renderRouting.tsx");

interface Document {
  readonly routing: RoutingModule;
  readonly helper: HelperModule;
  readonly PlaceholderRoutes: ComponentType<AppRoutingProps>;
  readonly wallet:
    Awaited<ReturnType<typeof import("../test/wallet/testWallet.ts").createConnectedTestWallet>> | undefined;
  readonly config: import("wagmi").Config;
}

/** A new document opened at `url`: boot step 2 runs on it, then the app's modules load. */
async function openDocument(url: string, walletChain?: number): Promise<Document> {
  vi.resetModules();
  window.history.replaceState(null, "", url);
  const routing = await import("./index.ts");
  routing.captureEmailConfirmation(window);
  const helper = await import("../test/routing/renderRouting.tsx");
  const { PlaceholderRoutes } = await import("../test/routing/placeholderRoutes.tsx");
  const wallets = await import("../test/wallet/testWallet.ts");
  const wallet =
    walletChain === undefined ? undefined : await wallets.createConnectedTestWallet({ chainId: walletChain });
  const config = wallet?.config ?? wallets.createTestWallet().config;
  return { routing, helper, PlaceholderRoutes, wallet, config };
}

const here = () => `${window.location.pathname}${window.location.search}${window.location.hash}`;

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** A confirmation page that starts the operation when it mounts, as the real page will, recording what it got. */
function startingPage(
  routing: RoutingModule,
  run: (params: EmailConfirmationParams) => Promise<EmailConfirmationOutcome>,
) {
  const promises: (Promise<EmailConfirmationOutcome> | undefined)[] = [];
  function EmailConfirmation({ entryId }: EmailConfirmationPageProps) {
    useEffect(() => {
      promises.push(routing.startEmailConfirmation(entryId, run));
    }, [entryId]);
    return (
      <main>
        <h1>Confirming</h1>
      </main>
    );
  }
  const Plain = ({ chainLabel }: { readonly chainLabel: string }) => (
    <main>
      <h1>Other page</h1>
      <p>{chainLabel}</p>
    </main>
  );
  const Routes = routing.createAppRoutes({
    Home: Plain,
    EmailConfirmation,
    Courts: Plain,
    JoinCourt: Plain,
    Cases: Plain,
    Case: Plain,
    Tokens: Plain,
    ConvertPnk: Plain,
  });
  return { Routes, promises };
}

// Each test imports the app's modules afresh. The first import also transforms them, which can take seconds on a busy
// machine; doing it once here keeps that cost out of each test's time limit.
beforeAll(async () => {
  await Promise.all([
    import("./index.ts"),
    import("../test/routing/renderRouting.tsx"),
    import("../test/routing/placeholderRoutes.tsx"),
    import("../test/wallet/testWallet.ts"),
    import("../test/wallet/appKitEnvironment.ts"),
  ]);
});

beforeEach(async () => {
  const { stubOfflineFetch } = await import("../test/wallet/appKitEnvironment.ts");
  stubOfflineFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

const heading = () => screen.getByRole("heading", { level: 1 }).textContent;

describe("an email confirmation link", () => {
  for (const [url, path] of [
    [`/1/${LINK}`, "/1/"],
    [`/1/?address=${ADDRESS}&token=${TOKEN}#/settings/email-confirmation`, "/1/"],
    [`/1/?utm=x${LINK}`, "/1/?utm=x"],
    [`/${LINK}`, "/"],
  ] as const) {
    it(`opened as ${url.replace(ADDRESS, "A").replace(TOKEN, "T")} shows the confirmation page, its entry marked`, async () => {
      const { helper, PlaceholderRoutes, config, routing } = await openDocument(url);
      expect(here()).toBe(path);
      const view = helper.renderRouting(PlaceholderRoutes, { config, entries: [path] });
      await settle();
      expect(heading()).toBe("Email confirmation");
      const { state, action, pathname } = view.current();
      expect(action).toBe("REPLACE");
      expect(pathname).toBe("/1/");
      expect(JSON.stringify(state)).not.toContain(TOKEN);
      expect(JSON.stringify(state)).not.toContain(ADDRESS);
      const entryId = (state as { emailConfirmation?: unknown }).emailConfirmation;
      expect(typeof entryId).toBe("string");
      const run = vi.fn(() => Promise.resolve<EmailConfirmationOutcome>({ outcome: "failed" }));
      expect(routing.startEmailConfirmation(entryId as string, run)).toBeDefined();
      expect(run).toHaveBeenCalledTimes(1);
    });
  }

  it("on a page other than home shows that page, holding nothing", async () => {
    const { helper, PlaceholderRoutes, config } = await openDocument(`/1/courts${LINK}`);
    expect(here()).toBe("/1/courts");
    const view = helper.renderRouting(PlaceholderRoutes, { config, entries: ["/1/courts"] });
    await settle();
    expect(heading()).toBe("Courts");
    expect(view.seen).toHaveLength(1);
  });

  it("keeps unrelated navigation state in the replace that marks its entry", async () => {
    const { helper, PlaceholderRoutes, config } = await openDocument(`/${LINK}`);
    const view = helper.renderRouting(PlaceholderRoutes, {
      config,
      entries: [{ pathname: "/", state: { from: "menu" } }],
    });
    await settle();
    expect(view.current().state).toMatchObject({ from: "menu", emailConfirmation: expect.any(String) as unknown });
  });

  it("with the legacy parameter is marked by the replace that drops it", async () => {
    const { helper, PlaceholderRoutes, config } = await openDocument(`/1/?requiredChainId=100${LINK}`);
    expect(here()).toBe("/1/?requiredChainId=100");
    const view = helper.renderRouting(PlaceholderRoutes, { config, entries: ["/1/?requiredChainId=100"] });
    await settle();
    expect(view.seen.map(helper.urlOf)).toEqual(["/1/?requiredChainId=100", "/1/"]);
    expect(heading()).toBe("Email confirmation");
  });

  it("keeps its entry through a follow of the wallet's chain", async () => {
    const { helper, PlaceholderRoutes, wallet, config } = await openDocument(`/1/${LINK}`, 1);
    const view = helper.renderRouting(PlaceholderRoutes, { config, entries: ["/1/"] });
    await settle();
    act(() => {
      wallet?.changeChain(100);
    });
    await settle();
    expect(helper.urlOf(view.current())).toBe("/100/");
    expect(heading()).toBe("Email confirmation");
  });

  for (const [url, path] of [
    [`/${LINK}`, "/"],
    [`/1/?requiredChainId=100${LINK}`, "/1/?requiredChainId=100"],
  ] as const) {
    it(`opened as ${url.replace(ADDRESS, "A").replace(TOKEN, "T")} with the wallet on an unsupported network marks its entry, the URL kept`, async () => {
      const { helper, PlaceholderRoutes, config } = await openDocument(url, 137);
      const view = helper.renderRouting(PlaceholderRoutes, { config, entries: [path] });
      await settle();
      expect(heading()).toBe("Unsupported network");
      expect(view.seen.map(helper.urlOf)).toEqual([path, path]);
      expect(view.current()).toMatchObject({
        action: "REPLACE",
        state: { emailConfirmation: expect.any(String) as unknown },
      });
    });
  }

  it("on another chain than the wallet's shows the confirmation without the switch dialog", async () => {
    const { helper, PlaceholderRoutes, config } = await openDocument(`/100/${LINK}`, 1);
    helper.renderRouting(PlaceholderRoutes, { config, entries: ["/100/"] });
    await settle();
    expect(heading()).toBe("Email confirmation");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("starts the confirmation once under StrictMode, and Back to its entry gets the same operation", async () => {
    const { helper, routing, config } = await openDocument(`/1/${LINK}`);
    const run = vi.fn((params: EmailConfirmationParams) => {
      void params;
      return Promise.resolve<EmailConfirmationOutcome>({ outcome: "expired" });
    });
    const { Routes, promises } = startingPage(routing, run);
    const view = helper.renderRouting(Routes, { config, entries: ["/1/"], strict: true });
    await settle();
    expect(heading()).toBe("Confirming");
    // StrictMode runs the page's effect a second time on mount: two starts, one run.
    expect(promises).toHaveLength(2);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith({ ok: true, address: ADDRESS, token: TOKEN });
    await act(async () => {
      await view.navigate()("/1/courts");
    });
    await settle();
    expect(heading()).toBe("Other page");
    await act(async () => {
      await view.navigate()(-1);
    });
    await settle();
    expect(heading()).toBe("Confirming");
    expect(run).toHaveBeenCalledTimes(1);
    expect(promises.length).toBeGreaterThan(2);
    expect(new Set(promises).size).toBe(1);
    expect(promises[0]).toBeDefined();
  });

  it("is not shown on another entry of the same path: a push to it shows Home", async () => {
    const { helper, PlaceholderRoutes, config } = await openDocument(`/1/${LINK}`);
    const view = helper.renderRouting(PlaceholderRoutes, { config, entries: ["/1/"] });
    await settle();
    await act(async () => {
      await view.navigate()("/1/");
    });
    await settle();
    expect(view.current().action).toBe("PUSH");
    expect(heading()).toBe("Home");
  });

  it("is not shown on an entry the browser makes for a hash edited in the address bar", async () => {
    const { PlaceholderRoutes, config, helper } = await openDocument(`/1/${LINK}`);
    const { BrowserRouter } = await import("react-router");
    const { WagmiProvider } = await import("wagmi");
    render(
      <WagmiProvider config={config} reconnectOnMount={false}>
        <BrowserRouter>
          <PlaceholderRoutes wallet={helper.walletOf(config)} storage={undefined} />
        </BrowserRouter>
      </WagmiProvider>,
    );
    await settle();
    expect(heading()).toBe("Email confirmation");
    await act(async () => {
      window.history.pushState(null, "", "/1/#edited");
      window.dispatchEvent(new PopStateEvent("popstate", { state: null }));
      await Promise.resolve();
    });
    await settle();
    expect(heading()).toBe("Home");
    await act(async () => {
      window.history.back();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await settle();
    expect(heading()).toBe("Email confirmation");
  });

  it("after a reload of the cleaned page shows Home", async () => {
    const first = await openDocument(`/1/${LINK}`);
    const view = first.helper.renderRouting(first.PlaceholderRoutes, { config: first.config, entries: ["/1/"] });
    await settle();
    const { state } = view.current();
    view.unmount();
    const reloaded = await openDocument("/1/");
    reloaded.helper.renderRouting(reloaded.PlaceholderRoutes, {
      config: reloaded.config,
      entries: [{ pathname: "/1/", state }],
    });
    await settle();
    expect(heading()).toBe("Home");
  });

  it("the confirmation page placeholder starts nothing and sends nothing", async () => {
    const { helper, PlaceholderRoutes, config, routing } = await openDocument(`/1/${LINK}`);
    const view = helper.renderRouting(PlaceholderRoutes, { config, entries: ["/1/"] });
    await settle();
    expect(heading()).toBe("Email confirmation");
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
    const entryId = (view.current().state as { emailConfirmation: string }).emailConfirmation;
    const run = vi.fn(() => Promise.resolve<EmailConfirmationOutcome>({ outcome: "failed" }));
    routing.startEmailConfirmation(entryId, run);
    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe("a confirmation link under StrictMode with the app's own placeholder", () => {
  it("renders the placeholder", async () => {
    const { helper, PlaceholderRoutes, config } = await openDocument(`/1/${LINK}`);
    helper.renderRouting(PlaceholderRoutes, { config, entries: ["/1/"], strict: true });
    await settle();
    expect(heading()).toBe("Email confirmation");
  });
});
