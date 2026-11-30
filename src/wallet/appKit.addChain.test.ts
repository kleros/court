import { gnosis, gnosisChiado, mainnet, sepolia } from "@reown/appkit/networks";
import { ApiController } from "@reown/appkit-controllers";
import { getBlockchainApiRpcUrl } from "@reown/appkit-utils";
import { connect } from "wagmi/actions";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { chainName, explorerBaseUrl } from "../core/index.ts";
import { TEST_ENV } from "../test/env.ts";
import { installOfflineAppKitEnvironment } from "../test/wallet/appKitEnvironment.ts";
import { createFakeInjectedWallet, type FakeInjectedWallet } from "../test/wallet/fakeInjectedWallet.ts";
import { TEST_ACCOUNT } from "../test/wallet/testWallet.ts";
import { createWallet } from "./setup.ts";
import { networkSwitch, type SwitchResult } from "./switchChain.ts";

// A file of its own: AppKit's controllers are module singletons (see appKit.unreachable.test.ts).

const CONFIGURED_RPCS = new Set<string>([
  TEST_ENV.REACT_APP_WEB3_FALLBACK_HTTPS_URL,
  TEST_ENV.REACT_APP_WEB3_FALLBACK_XDAI_HTTPS_URL,
  TEST_ENV.REACT_APP_WEB3_FALLBACK_SEPOLIA_HTTPS_URL,
  TEST_ENV.REACT_APP_WEB3_FALLBACK_CHIADO_HTTPS_URL,
]);

/** Each chain's own default RPC, as its definition gives it before AppKit adds its own. */
const CHAIN_DEFAULTS = new Map(
  [mainnet, gnosis, sepolia, gnosisChiado].map((chain) => [Number(chain.id), chain.rpcUrls.default.http[0]]),
);

/** Which kind of RPC a URL is, so a failing assertion names the kind and never the URL. */
function rpcKind(chainId: number, url: string): string {
  if (url === "") return "empty";
  if (CONFIGURED_RPCS.has(url)) return "configured read RPC";
  if (url === CHAIN_DEFAULTS.get(chainId)) return "chain default";
  // The one AppKit builds for the chain and the project.
  if (url === getBlockchainApiRpcUrl(`eip155:${String(chainId)}`, TEST_ENV.REACT_APP_WALLETCONNECT_PROJECT_ID))
    return "Reown RPC";
  return "other";
}

it("names an RPC Reown's only when it is the one AppKit builds for that chain and project", () => {
  const reown = getBlockchainApiRpcUrl("eip155:1", TEST_ENV.REACT_APP_WALLETCONNECT_PROJECT_ID);
  expect(rpcKind(1, reown)).toBe("Reown RPC");
  expect(rpcKind(100, reown)).toBe("other");
  const otherService = new URL("https://rpc.invalid/");
  otherService.searchParams.set("projectId", TEST_ENV.REACT_APP_WALLETCONNECT_PROJECT_ID);
  expect(rpcKind(1, otherService.href)).toBe("other");
});

describe("a switch to a chain the browser wallet lacks, on AppKit's wagmi config", () => {
  let browserWallet: FakeInjectedWallet;
  const results: SwitchResult[] = [];

  beforeAll(async () => {
    installOfflineAppKitEnvironment();
    vi.spyOn(ApiController, "fetchProjectConfig").mockRejectedValue(new Error("Unit tests have no network."));
    // The wallet knows only a chain Court does not run on, so every switch asks it to add the chain.
    browserWallet = createFakeInjectedWallet({ accounts: [TEST_ACCOUNT], knownChains: [5] });
    browserWallet.announce();
    const wallet = createWallet(window.location.origin);
    await wallet.connect.hasEmbeddedWallet();
    const connector = wallet.config.connectors.find((candidate) => candidate.id === browserWallet.info.rdns);
    if (connector === undefined) throw new Error("The announced wallet was not discovered.");
    await connect(wallet.config, { connector });
    for (const chainId of [1, 100, 11155111, 10200]) results.push(await networkSwitch(wallet.config).switchTo(chainId));
  });

  it("asks the wallet to add each chain, and then the wallet is on it", () => {
    expect(results).toEqual([{ ok: true }, { ok: true }, { ok: true }, { ok: true }]);
    expect(browserWallet.addChainRequests.map((request) => Number(request.chainId))).toEqual([1, 100, 11155111, 10200]);
  });

  it("never hands the wallet a read RPC configured for the app", () => {
    const kinds = browserWallet.addChainRequests.flatMap((request) =>
      request.rpcUrls.map((url) => rpcKind(Number(request.chainId), url)),
    );
    expect(kinds).not.toContain("configured read RPC");
  });

  it("asks the wallet to add Gnosis with Court's name, currency and block explorer, and only the chain's own public RPC", () => {
    const gnosisRequest = browserWallet.addChainRequests.find((request) => Number(request.chainId) === 100);
    expect(gnosisRequest?.chainId).toBe("0x64");
    expect(gnosisRequest?.chainName).toBe("Gnosis Chain");
    expect(gnosisRequest?.chainName).toBe(chainName(100));
    expect(gnosisRequest?.nativeCurrency).toEqual({ name: "xDAI", symbol: "xDAI", decimals: 18 });
    // Compared by kind, so a failure never prints an address.
    expect(
      gnosisRequest?.blockExplorerUrls?.map((url) => (url === explorerBaseUrl(100) ? "Court's explorer" : "other")),
    ).toEqual(["Court's explorer"]);
    expect(gnosisRequest?.rpcUrls.map((url) => rpcKind(100, url))).toEqual(["chain default"]);
  });

  it("sends the expected RPC kind for each Court chain", () => {
    // Ethereum and Sepolia: recorded, not chosen (AppKit puts Reown's RPC first there), so a library update that changes
    // it flips this assertion. Gnosis: its own public RPC, which Court sets. Chiado: its own, as AppKit leaves it.
    const kinds = Object.fromEntries(
      browserWallet.addChainRequests.map((request) => [
        Number(request.chainId),
        request.rpcUrls.map((url) => rpcKind(Number(request.chainId), url)),
      ]),
    );
    expect(kinds).toEqual({
      1: ["Reown RPC"],
      100: ["chain default"],
      11155111: ["Reown RPC"],
      10200: ["chain default"],
    });
  });
});
