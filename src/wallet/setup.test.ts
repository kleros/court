import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chainName, explorerBaseUrl } from "../core/index.ts";
import { stubTestEnv, TEST_ENV } from "../test/env.ts";
import { stubOfflineFetch } from "../test/wallet/appKitEnvironment.ts";
import { rpcKind } from "../test/wallet/appKitFixtures.ts";
import { hasConnectPress } from "./connectPress.ts";
import { createWallet, readOnlyWallet, walletTransports } from "./setup.ts";

// AppKit itself is replaced (createAppKit only, from the entry setup imports); the wagmi adapter is the real one, so the
// config AppKit is handed is the one the app gets.
const appKit = vi.hoisted(() => {
  const state = {
    /** The options of every createAppKit call. */
    options: [] as Record<string, unknown>[],
    /** What AppKit's registry holds once ready. */
    connectors: [] as { id: string; type: string }[],
    /** The public methods called, in order. */
    calls: [] as string[],
    /** A method that throws. */
    failing: undefined as "ready" | "switchNetwork" | "open" | undefined,
    /** Every theme mode AppKit was set to after its creation. */
    themeModes: [] as string[],
  };
  const call = (name: "ready" | "switchNetwork" | "open", detail = "") => {
    state.calls.push(detail === "" ? name : `${name} ${detail}`);
    return state.failing === name ? Promise.reject(new Error(`${name} failed`)) : Promise.resolve();
  };
  const instance = {
    ready: () => call("ready"),
    getConnectors: () => state.connectors,
    switchNetwork: (network: { readonly id: number }) => call("switchNetwork", String(network.id)),
    open: (options: { readonly view: string }) => call("open", options.view),
    setThemeMode: (mode: string) => {
      state.themeModes.push(mode);
    },
  };
  return { state, instance };
});

vi.mock("@reown/appkit/react", () => ({
  createAppKit: (options: Record<string, unknown>) => {
    appKit.state.options.push(options);
    return appKit.instance;
  },
}));

let fetch: ReturnType<typeof stubOfflineFetch>;

interface ChainView {
  readonly id: number;
  readonly name: string;
  readonly nativeCurrency: unknown;
  readonly blockExplorers?: { readonly default: { readonly url: string } };
  readonly rpcUrls: Record<string, { readonly http: readonly string[] } | undefined>;
}

/** What Court shows for Gnosis, with the explorer by kind. */
function gnosisAsShown(chain: ChainView | undefined) {
  return {
    name: chain?.name,
    nativeCurrency: chain?.nativeCurrency,
    explorer: chain?.blockExplorers?.default.url === explorerBaseUrl(100) ? "Court's explorer" : "other",
  };
}

const COURT_GNOSIS = {
  name: "Gnosis Chain",
  nativeCurrency: { name: "xDAI", symbol: "xDAI", decimals: 18 },
  explorer: "Court's explorer",
};

beforeEach(() => {
  fetch = stubOfflineFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
  stubTestEnv();
  appKit.state.options = [];
  appKit.state.connectors = [];
  appKit.state.calls = [];
  appKit.state.failing = undefined;
  appKit.state.themeModes = [];
});

describe("createWallet with a Reown project id", () => {
  it("hands AppKit the wagmi adapter whose config the app gets, Court's four networks, and no wallet list", () => {
    const wallet = createWallet("https://court.invalid", "light");
    const [options] = appKit.state.options;
    expect(wallet.canConnect).toBe(true);
    expect(options?.projectId).toBe(TEST_ENV.REACT_APP_WALLETCONNECT_PROJECT_ID);
    const adapters = options?.adapters as { readonly wagmiConfig: unknown }[];
    expect(adapters).toHaveLength(1);
    expect(adapters[0]?.wagmiConfig).toBe(wallet.config);
    expect((options?.networks as { readonly id: number }[]).map((network) => network.id)).toEqual([
      1, 100, 11155111, 10200,
    ]);
    expect(wallet.config.chains.map((chain) => chain.id)).toEqual([1, 100, 11155111, 10200]);
    for (const option of ["connectors", "featuredWalletIds", "includeWalletIds", "excludeWalletIds"])
      expect(options).not.toHaveProperty(option);
  });

  it("keeps every optional feature off and lets the app show a wallet on another chain", () => {
    createWallet("https://court.invalid", "light");
    const [options] = appKit.state.options;
    expect(options?.features).toEqual({ analytics: false, email: false, socials: [], swaps: false, onramp: false });
    expect(options?.allowUnsupportedChain).toBe(true);
  });

  it("gives the modal the UI library's sans-serif stack, the page's font, and no default network", () => {
    createWallet("https://court.invalid", "light");
    const [options] = appKit.state.options;
    const libraryCss = readFileSync("node_modules/@kleros/ui-components-library/dist/assets/index.css", "utf8");
    const librarySans = /--font-sans:([^;}]+)/.exec(libraryCss)?.[1];
    expect(librarySans).toBeDefined();
    const stack = (value: string | undefined) => value?.split(",").map((family) => family.trim());
    expect(stack((options?.themeVariables as Record<string, string>)["--w3m-font-family"])).toEqual(stack(librarySans));
    expect(Object.keys(options?.themeVariables ?? {})).toEqual(["--w3m-font-family"]);
    expect(options).not.toHaveProperty("defaultNetwork");
  });

  for (const mode of ["light", "dark"] as const) {
    it(`opens the modal in the page's theme, ${mode}, and follows each later change`, () => {
      const wallet = createWallet("https://court.invalid", mode);
      expect(appKit.state.options[0]?.themeMode).toBe(mode);
      expect(appKit.state.themeModes).toEqual([]);
      wallet.setThemeMode(mode === "light" ? "dark" : "light");
      expect(appKit.state.themeModes).toEqual([mode === "light" ? "dark" : "light"]);
    });
  }

  it("describes the app with the page's origin", () => {
    createWallet("https://court.invalid", "light");
    expect(appKit.state.options[0]?.metadata).toEqual({
      name: "Kleros Court",
      description: "Kleros Court",
      url: "https://court.invalid",
      icons: ["https://court.invalid/icon-192.png"],
    });
  });

  it("names Gnosis, its currency and its block explorer as Court shows them, for AppKit, wagmi and the read-only config", () => {
    expect(COURT_GNOSIS.name).toBe(chainName(100));
    const wallet = createWallet("https://court.invalid", "light");
    const networks = appKit.state.options[0]?.networks as readonly ChainView[];
    expect(gnosisAsShown(networks.find((network) => network.id === 100))).toEqual(COURT_GNOSIS);
    expect(gnosisAsShown(wallet.config.chains.find((chain) => chain.id === 100))).toEqual(COURT_GNOSIS);
    expect(gnosisAsShown(readOnlyWallet().config.chains.find((chain) => chain.id === 100))).toEqual(COURT_GNOSIS);
  });

  it("gives AppKit and the wagmi adapter Gnosis's own public RPC as its first RPC, and no other chain a custom one", () => {
    const wallet = createWallet("https://court.invalid", "light");
    const custom = appKit.state.options[0]?.customRpcUrls as
      Record<string, readonly { readonly url: string }[]> | undefined;
    expect(
      Object.fromEntries(
        Object.entries(custom ?? {}).map(([id, urls]) => [id, urls.map(({ url }) => rpcKind(100, url))]),
      ),
    ).toEqual({ "eip155:100": ["chain default"] });
    // Two lists, because the two ways a wallet is asked to add a chain read different ones: the app's switch (wagmi's
    // switchChain with no add parameters) sends rpcUrls.default.http[0], and AppKit's own switch (its network list,
    // through the adapter) sends rpcUrls.chainDefault.http[0]. The custom RPC goes first in default, ahead of Reown's,
    // and is chainDefault's only entry; the other chains keep what AppKit gives them.
    const lists = (name: "default" | "chainDefault") =>
      Object.fromEntries(
        (wallet.config.chains as readonly ChainView[]).map((chain) => [
          chain.id,
          chain.rpcUrls[name]?.http.map((url) => rpcKind(chain.id, url)),
        ]),
      );
    expect(lists("default")).toEqual({
      1: ["Reown RPC"],
      100: ["chain default", "Reown RPC"],
      11155111: ["Reown RPC"],
      10200: ["chain default"],
    });
    expect(lists("chainDefault")).toEqual({
      1: ["chain default"],
      100: ["chain default"],
      11155111: ["chain default"],
      10200: ["chain default"],
    });
  });

  it("keeps the configured Gnosis transport first and Reown second", () => {
    const { transport } = createWallet("https://court.invalid", "light").config.getClient({ chainId: 100 });
    const transports = (
      transport as { readonly transports?: readonly { readonly value?: { readonly url?: string } }[] }
    ).transports;
    expect(transports?.map((candidate) => rpcKind(100, candidate.value?.url))).toEqual([
      "configured read RPC",
      "Reown RPC",
    ]);
  });

  it("builds a transport for each of Court's chains", () => {
    expect(Object.keys(walletTransports()).map(Number)).toEqual([1, 100, 10200, 11155111]);
  });

  it("hands the wagmi adapter those transports: a chain with no RPC configured rejects every read and fetches nothing", async () => {
    // Chiado, because AppKit puts its own RPC behind ours on the chains Reown serves.
    stubTestEnv({ REACT_APP_WEB3_FALLBACK_CHIADO_HTTPS_URL: "" });
    vi.resetModules();
    const setup = await import("./setup.ts");
    const client = setup.createWallet("https://court.invalid", "light").config.getClient({ chainId: 10200 });
    await expect(client.request({ method: "eth_blockNumber" })).rejects.toThrow("No RPC is configured for this chain.");
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("Connect", () => {
  it("with AppKit holding an embedded wallet, answers embedded-wallet and neither switches nor opens", async () => {
    appKit.state.connectors = [
      { id: "injected", type: "INJECTED" },
      { id: "AUTH", type: "AUTH" },
    ];
    const { connect } = createWallet("https://court.invalid", "light");
    await expect(connect.hasEmbeddedWallet()).resolves.toBe(true);
    await expect(connect.open(100)).resolves.toEqual({ ok: false, reason: "embedded-wallet" });
    expect(appKit.state.calls).toEqual(["ready", "ready"]);
  });

  for (const connector of [
    { id: "AUTH", type: "EXTERNAL" },
    { id: "social", type: "auth" },
  ]) {
    it(`counts a connector with id AUTH, or of type auth in any letter case, as the embedded wallet: ${connector.id} of type ${connector.type}`, async () => {
      appKit.state.connectors = [connector];
      await expect(createWallet("https://court.invalid", "light").connect.hasEmbeddedWallet()).resolves.toBe(true);
    });
  }

  it("without one, makes the page's chain AppKit's network, then opens the Connect view, marked as a Connect press", async () => {
    appKit.state.connectors = [{ id: "injected", type: "INJECTED" }];
    const { config, connect } = createWallet("https://court.invalid", "light");
    expect(hasConnectPress(config)).toBe(false);
    await expect(connect.open(100)).resolves.toEqual({ ok: true });
    expect(appKit.state.calls).toEqual(["ready", "switchNetwork 100", "open Connect"]);
    expect(hasConnectPress(config)).toBe(true);
  });

  it("for a chain that is not one of Court's, or no chain, only opens the Connect view", async () => {
    const { connect } = createWallet("https://court.invalid", "light");
    await expect(connect.open(137)).resolves.toEqual({ ok: true });
    await expect(connect.open()).resolves.toEqual({ ok: true });
    expect(appKit.state.calls).toEqual(["ready", "open Connect", "ready", "open Connect"]);
  });

  for (const failing of ["ready", "switchNetwork", "open"] as const) {
    it(`answers failed when AppKit's ${failing} throws, leaving no Connect press marked`, async () => {
      appKit.state.failing = failing;
      const { config, connect } = createWallet("https://court.invalid", "light");
      await expect(connect.open(1)).resolves.toEqual({ ok: false, reason: "failed" });
      expect(hasConnectPress(config)).toBe(false);
    });
  }
});
