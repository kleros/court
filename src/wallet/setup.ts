import { WagmiAdapter } from "@reown/appkit-adapter-wagmi";
import { gnosis, gnosisChiado, mainnet, sepolia, type AppKitNetwork } from "@reown/appkit/networks";
// The React entry, as Reown documents it for a React app; the app uses no AppKit hook or element.
import { createAppKit, type AppKit } from "@reown/appkit/react";
import { createConfig, custom, http, type Config, type Transport } from "wagmi";
import { chainName, explorerBaseUrl } from "../core/index.ts";
import { env } from "../env.ts";
import { markingConnectPresses } from "./connectPress.ts";

/**
 * Gnosis with the name, currency and block explorer Court shows for it. A wallet that lacks the chain is asked to add it
 * with these.
 */
const gnosisChain = {
  ...gnosis,
  name: chainName(100),
  nativeCurrency: { name: "xDAI", symbol: "xDAI", decimals: 18 },
  blockExplorers: { default: { name: "Blockscout", url: explorerBaseUrl(100) } },
} as const;

/** The chains Court V1 runs on: Ethereum and Gnosis, plus their testnets. */
const networks: [AppKitNetwork, ...AppKitNetwork[]] = [mainnet, gnosisChain, sepolia, gnosisChiado];

/**
 * Gnosis's own public RPC put first in the chain's RPC list, which wagmi hands a wallet asked to add the chain; AppKit
 * would otherwise put Reown's RPC there, which carries the project id. It moves no read: Court's chain reads use core's
 * read client, and wagmi's reads keep the transports below, which take precedence over it. A new or renegotiated
 * WalletConnect session's RPC map for Gnosis also gets this public RPC.
 */
const customRpcUrls = { "eip155:100": [{ url: gnosis.rpcUrls.default.http[0] }] };

export type ConnectResult =
  { readonly ok: true } | { readonly ok: false; readonly reason: "embedded-wallet" | "failed" | "not-configured" };

export interface WalletConnect {
  /**
   * Opens AppKit's Connect view, first making `chainId` (the page's chain) AppKit's network when it is one of Court's,
   * so a WalletConnect session starts there. Never opens it while AppKit holds an embedded wallet.
   */
  open(chainId?: number): Promise<ConnectResult>;
  /** True once AppKit is ready with an embedded-wallet connector registered. */
  hasEmbeddedWallet(): Promise<boolean>;
}

export type ThemeMode = "light" | "dark";

export interface Wallet {
  readonly config: Config;
  /** False without a Reown project id: the app can read, but nothing can connect. */
  readonly canConnect: boolean;
  readonly connect: WalletConnect;
  /** Puts AppKit's window in the page's theme; does nothing where there is no AppKit. */
  readonly setThemeMode: (mode: ThemeMode) => void;
}

/**
 * The page's own font token, so AppKit's window resolves the family the page renders: AppKit writes the value into its
 * CSS, where the variable resolves on the root element. A copied list drifts (the library and the Tailwind the app
 * compiles name different stacks) and picks another font on some systems. Naming a family also stops AppKit loading
 * its own fonts from another origin, its monospace one included, which has no setting: the labels AppKit draws in it
 * (its buttons' default, such as "Copy link") fall back to the browser's default font (reown-com/appkit#5681). They
 * are left as AppKit draws them.
 */
const FONT_FAMILY = "var(--font-sans)";

function transport(url: string | undefined): Transport {
  if (url !== undefined) return http(url);
  return custom(
    { request: () => Promise.reject(new Error("No RPC is configured for this chain.")) },
    { retryCount: 0 },
  );
}

/** Our RPC where one is configured; otherwise a transport that rejects every request, never a public default. */
export function walletTransports(): Record<number, Transport> {
  return {
    [mainnet.id]: transport(env.rpcUrls[1]),
    [gnosis.id]: transport(env.rpcUrls[100]),
    [sepolia.id]: transport(env.rpcUrls[11155111]),
    [gnosisChiado.id]: transport(env.rpcUrls[10200]),
  };
}

const READ_ONLY_CONNECT: WalletConnect = {
  open: () => Promise.resolve({ ok: false, reason: "not-configured" }),
  hasEmbeddedWallet: () => Promise.resolve(false),
};

/** No connector and no discovery of announced browser wallets: no wallet is added, reconnected or asked anything. */
export function readOnlyWallet(): Wallet {
  const config = createConfig({
    chains: [mainnet, gnosisChain, sepolia, gnosisChiado],
    transports: walletTransports(),
    connectors: [],
    multiInjectedProviderDiscovery: false,
    ssr: false,
  });
  return { config, canConnect: false, connect: READ_ONLY_CONNECT, setThemeMode: () => undefined };
}

/** AppKit's embedded (custodial) wallet: the connector with id or type AUTH. */
const isEmbeddedWallet = (connector: { readonly id: string; readonly type: string }) =>
  connector.id === "AUTH" || connector.type.toUpperCase() === "AUTH";

function appKitConnect(appKit: AppKit): WalletConnect {
  const hasEmbeddedWallet = async () => {
    await appKit.ready();
    return appKit.getConnectors().some(isEmbeddedWallet);
  };
  return {
    hasEmbeddedWallet,
    async open(chainId) {
      try {
        // Checked at every open, not only by the control: the Reown dashboard can turn on social login, and AppKit then
        // registers its embedded wallet whatever the local features say.
        if (await hasEmbeddedWallet()) return { ok: false, reason: "embedded-wallet" };
        const network = networks.find((candidate) => candidate.id === chainId);
        if (network !== undefined) await appKit.switchNetwork(network);
        await appKit.open({ view: "Connect" });
        return { ok: true };
      } catch {
        return { ok: false, reason: "failed" };
      }
    },
  };
}

/**
 * Reown AppKit with its wagmi adapter, set up as Reown documents it, with every wallet AppKit offers, its window in
 * `themeMode` (the page's theme). Called once per document: AppKit's React entry keeps the first AppKit it creates, so
 * a second call would pair a new wagmi config with the first modal.
 */
export function createWallet(origin: string, themeMode: ThemeMode): Wallet {
  const projectId = env.walletConnectProjectId;
  if (projectId === undefined) return readOnlyWallet();
  const adapter = new WagmiAdapter({ projectId, networks, customRpcUrls, transports: walletTransports(), ssr: false });
  const appKit = createAppKit({
    adapters: [adapter],
    networks,
    customRpcUrls,
    projectId,
    metadata: {
      name: "Kleros Court",
      description: "Kleros Court",
      url: origin,
      icons: [`${origin}/icon-192.png`],
    },
    // The app shows its own state for a wallet on another chain.
    allowUnsupportedChain: true,
    // Every optional feature off. Settings made on the Reown dashboard take precedence over these (an unset swaps or
    // onramp takes the dashboard's), so they must stay off there too.
    features: { analytics: false, email: false, socials: [], swaps: false, onramp: false },
    themeMode,
    // The window, with every layer AppKit draws inside it, just above the app's toast stack (z-100001 in
    // src/shell/ToastStack.tsx), so no toast covers it; that is also above react-aria's popovers (100000).
    themeVariables: { "--w3m-font-family": FONT_FAMILY, "--w3m-z-index": 100002 },
  });
  return {
    config: adapter.wagmiConfig,
    canConnect: true,
    connect: markingConnectPresses(adapter.wagmiConfig, appKitConnect(appKit)),
    setThemeMode: (mode) => {
      appKit.setThemeMode(mode);
    },
  };
}
