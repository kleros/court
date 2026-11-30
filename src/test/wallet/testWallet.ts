import { custom, defineChain, getAddress, numberToHex, type Chain, type Hex } from "viem";
import { vi } from "vitest";
import { createConfig, createStorage, mock, type Connector } from "wagmi";
import { connect, disconnect, reconnect, watchConnections } from "wagmi/actions";
import { memoryStorage, rejection } from "../../core/testing/vote-fixture.ts";

export const TEST_ACCOUNT = "0x00000000000000000000000000000000000A11cE";
export const OTHER_ACCOUNT = "0x0000000000000000000000000000000000000B0b";
/** The wallet's default answer to eth_sendTransaction. */
export const TEST_HASH: Hex = `0x${"ab".repeat(32)}`;
/** The wallet's default answer to personal_sign: 65 bytes. */
export const TEST_SIGNATURE: Hex = `0x${"11".repeat(65)}`;

/** Court's four chains, each with its RPC on the reserved .invalid domain: nothing a test wallet does reaches a network. */
function testChain(id: number): Chain {
  return defineChain({
    id,
    name: `Chain ${String(id)}`,
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [`https://wallet.invalid/${String(id)}`] } },
  });
}

/** Court's chains with `first` first: wagmi's mock connector starts on the first chain. */
function testChains(first: number): readonly [Chain, ...Chain[]] {
  return [testChain(first), ...[1, 100, 11155111, 10200].filter((id) => id !== first).map(testChain)];
}

/** Tests read through core's own test transports, never through wagmi's. */
function rejectingTransports(chains: readonly Chain[]) {
  return Object.fromEntries(
    chains.map((chain) => [
      chain.id,
      custom({ request: () => Promise.reject(new Error("Tests never read through wagmi.")) }, { retryCount: 0 }),
    ]),
  );
}

interface ProviderRequest {
  readonly method: string;
  readonly params: readonly unknown[];
}

/** A request the wallet keeps open until the test answers it; left alone, it never settles. */
interface HeldRequest {
  /** The wallet answers with its default answer. */
  release(): void;
  /** The wallet answers with this error. */
  reject(error: unknown): void;
}

interface ProviderOptions {
  readonly accounts: readonly string[];
  readonly chainId: number;
  /** wallet_switchEthereumChain: the wallet switches (default), the user declines (EIP-1193 4001), or it fails. */
  readonly switchChain?: "approve" | "decline" | Error;
  /** personal_sign's answer for its params; default TEST_SIGNATURE. */
  readonly sign?: (params: readonly unknown[]) => unknown;
}

type HeldAnswer = { readonly ok: true } | { readonly ok: false; readonly error: unknown };

/**
 * The wallet behind a mock connector. wagmi's mock connector forwards every method it does not answer itself to its
 * chain's RPC, and answers eth_chainId from a value only its chainChanged event moves; this provider answers the
 * wallet's methods itself, from its own chain (so a test can move the wallet without the event), and refuses every
 * other method by name.
 */
function interceptProvider(connector: Connector, options: ProviderOptions) {
  let accounts = [...options.accounts];
  let chainId = options.chainId;
  const requests: ProviderRequest[] = [];
  const holds = new Map<string, Promise<HeldAnswer>[]>();
  /** The wallet is on `next` and tells wagmi, as a wallet does after any change of chain. */
  const moveChain = (next: number) => {
    chainId = next;
    connector.onChainChanged(numberToHex(next));
  };

  const answer = (method: string, params: readonly unknown[]): unknown => {
    switch (method) {
      case "eth_accounts":
      case "eth_requestAccounts":
        return [...accounts];
      case "eth_chainId":
        return numberToHex(chainId);
      case "personal_sign":
        return options.sign?.(params) ?? TEST_SIGNATURE;
      case "eth_sendTransaction":
        return TEST_HASH;
      case "wallet_switchEthereumChain": {
        const decision = options.switchChain ?? "approve";
        if (decision === "decline") throw rejection();
        if (decision instanceof Error) throw decision;
        moveChain(Number((params[0] as { readonly chainId: string }).chainId));
        return null;
      }
      default:
        throw Object.assign(new Error(`The test wallet does not answer ${method}.`), { code: 4200 });
    }
  };

  const provider = {
    async request({ method, params }: { readonly method: string; readonly params?: unknown }): Promise<unknown> {
      const list = Array.isArray(params) ? (params as readonly unknown[]) : [];
      requests.push({ method, params: list });
      const held = holds.get(method)?.shift();
      if (held === undefined) return answer(method, list);
      const settled = await held;
      if (!settled.ok) throw settled.error;
      return answer(method, list);
    },
  };
  vi.spyOn(connector, "getProvider").mockResolvedValue(provider);

  return {
    requests,
    count: (method: string) => requests.filter((request) => request.method === method).length,
    setAccounts(next: readonly string[]) {
      accounts = [...next];
    },
    /** The user changes the wallet's chain to `next` in the wallet itself, which tells wagmi. */
    changeChain: moveChain,
    /** The wallet moves to `next` without a chainChanged event, so wagmi's state keeps the old chain. */
    setChainSilently(next: number) {
      chainId = next;
    },
    /** Keeps the next request of `method` open until the test answers it (the handle may be used before it arrives). */
    holdNext(method: string): HeldRequest {
      let settle!: (answer: HeldAnswer) => void;
      const settled = new Promise<HeldAnswer>((resolve) => {
        settle = resolve;
      });
      holds.set(method, [...(holds.get(method) ?? []), settled]);
      return {
        release: () => settle({ ok: true }),
        reject: (error: unknown) => settle({ ok: false, error }),
      };
    },
  };
}

type TestWalletOptions = Partial<ProviderOptions>;

/** A wallet on wagmi's mock connector, behind interceptProvider. Starts disconnected. */
export function createTestWallet(options: TestWalletOptions = {}) {
  const { accounts = [TEST_ACCOUNT], chainId = 1 } = options;
  const chains = testChains(chainId);
  const config = createConfig({
    chains,
    transports: rejectingTransports(chains),
    connectors: [mock({ accounts: accounts.map((account) => getAddress(account)) as [Hex, ...Hex[]] })],
    storage: null,
    multiInjectedProviderDiscovery: false,
    ssr: false,
  });
  const [connector] = config.connectors;
  if (connector === undefined) throw new Error("The mock connector was not created.");
  const provider = interceptProvider(connector, { ...options, accounts, chainId });
  return {
    config,
    connector,
    ...provider,
    async connect() {
      await connect(config, { connector });
    },
    async disconnect() {
      await disconnect(config);
    },
    /** The user switches accounts in the wallet: it now lists `next`, the shown account first. */
    changeAccount(next: readonly string[]) {
      provider.setAccounts(next);
      connector.onAccountsChanged(next.map((account) => getAddress(account)));
    },
  };
}

type TestWallet = ReturnType<typeof createTestWallet>;

export async function createConnectedTestWallet(options: TestWalletOptions = {}): Promise<TestWallet> {
  const wallet = createTestWallet(options);
  await wallet.connect();
  return wallet;
}

/**
 * Two browser wallets that both allow the site, restored by wagmi's own reconnect as a load restores them: `first`
 * (TEST_ACCOUNT, on chain 1) is current and first in wagmi's connections, `other` (OTHER_ACCOUNT, on chain 100) after it.
 */
export async function createTwoRestoredWallets() {
  const chains = testChains(1);
  const config = createConfig({
    chains,
    transports: rejectingTransports(chains),
    connectors: [mock({ accounts: [TEST_ACCOUNT] }), mock({ accounts: [OTHER_ACCOUNT] })],
    storage: null,
    multiInjectedProviderDiscovery: false,
    ssr: false,
  });
  const [first, other] = config.connectors;
  if (first === undefined || other === undefined) throw new Error("The mock connectors were not created.");
  interceptProvider(first, { accounts: [TEST_ACCOUNT], chainId: 1 });
  interceptProvider(other, { accounts: [OTHER_ACCOUNT], chainId: 100 });
  vi.spyOn(first, "isAuthorized").mockResolvedValue(true);
  vi.spyOn(other, "isAuthorized").mockResolvedValue(true);
  await reconnect(config);
  return { config, first, other };
}

/**
 * The connections wagmi stored on an earlier visit, one per account, each to a mock connector on chain 1; the first is
 * current. wagmi stores each connector as an id, name, type and uid only.
 */
function storedConnections(accounts: readonly string[]): string {
  const uids = accounts.map((_, index) => `stored-${String(index)}`);
  return JSON.stringify({
    state: {
      connections: {
        __type: "Map",
        value: accounts.map((account, index) => [
          uids[index],
          {
            accounts: [account],
            chainId: 1,
            connector: { id: "mock", name: "Mock Connector", type: "mock", uid: uids[index] },
          },
        ]),
      },
      chainId: 1,
      current: uids[0],
    },
    version: 2,
  });
}

/**
 * A config for a returning visit, with wagmi's connection watcher subscribed before wagmi reads its storage, as Reown's
 * wagmi adapter subscribes it when the app builds the config; resolves once wagmi has read the stored connections back.
 */
async function createReturningConfig(
  chains: readonly [Chain, ...Chain[]],
  connectors: ReturnType<typeof mock>[],
  stored: string,
) {
  const config = createConfig({
    chains,
    transports: rejectingTransports(chains),
    connectors,
    storage: createStorage({ storage: memoryStorage({ "wagmi.store": stored }) }),
    multiInjectedProviderDiscovery: false,
    ssr: false,
  });
  watchConnections(config, { onChange: () => undefined });
  await vi.waitFor(() => {
    if (config.state.current === null) throw new Error("wagmi has not read the stored connection yet.");
  });
  return config;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

/**
 * A returning visit for wagmi's own reconnect: two installed wallets, `remembered` (authorised, now on chain 100) and
 * one never authorised, with the connection to `remembered` in wagmi's storage. wagmi's check of each waits until the
 * test answers it; answer both before the test ends, since wagmi starts no other reconnect while one waits.
 */
export async function createReturningTestWallet() {
  const config = await createReturningConfig(
    testChains(100),
    [mock({ accounts: [TEST_ACCOUNT] }), mock({ accounts: [OTHER_ACCOUNT] })],
    storedConnections([TEST_ACCOUNT]),
  );
  const [remembered, other] = config.connectors;
  if (remembered === undefined || other === undefined) throw new Error("The mock connectors were not created.");
  const rememberedWallet = interceptProvider(remembered, { accounts: [TEST_ACCOUNT], chainId: 100 });
  interceptProvider(other, { accounts: [OTHER_ACCOUNT], chainId: 100 });
  const authorization = deferred<boolean>();
  const probe = deferred<boolean>();
  vi.spyOn(remembered, "isAuthorized").mockReturnValueOnce(authorization.promise).mockResolvedValue(true);
  vi.spyOn(other, "isAuthorized").mockReturnValueOnce(probe.promise).mockResolvedValue(false);
  return {
    config,
    remembered,
    ...rememberedWallet,
    /** wagmi learns the remembered wallet still authorises the site, and restores its connection. */
    authorizeRemembered: () => authorization.resolve(true),
    /** wagmi learns the other wallet does not, which ends its reconnect. */
    endProbe: () => probe.resolve(false),
  };
}

/**
 * A returning visit with two remembered wallets that still authorise the site, `first` (TEST_ACCOUNT, now on chain 1)
 * and `other` (OTHER_ACCOUNT, now on chain 100), and a third installed wallet never authorised, whose check waits until
 * the test answers it. wagmi's own reconnect restores `first` as current, then `other`, then waits on the third; answer
 * it before the test ends, since wagmi starts no other reconnect while one waits.
 */
export async function createReturningTwoWallets() {
  const config = await createReturningConfig(
    testChains(1),
    [mock({ accounts: [TEST_ACCOUNT] }), mock({ accounts: [OTHER_ACCOUNT] }), mock({ accounts: [OTHER_ACCOUNT] })],
    storedConnections([TEST_ACCOUNT, OTHER_ACCOUNT]),
  );
  const [first, other, third] = config.connectors;
  if (first === undefined || other === undefined || third === undefined)
    throw new Error("The mock connectors were not created.");
  interceptProvider(first, { accounts: [TEST_ACCOUNT], chainId: 1 });
  interceptProvider(other, { accounts: [OTHER_ACCOUNT], chainId: 100 });
  interceptProvider(third, { accounts: [OTHER_ACCOUNT], chainId: 1 });
  vi.spyOn(first, "isAuthorized").mockResolvedValue(true);
  vi.spyOn(other, "isAuthorized").mockResolvedValue(true);
  const probe = deferred<boolean>();
  vi.spyOn(third, "isAuthorized").mockReturnValueOnce(probe.promise).mockResolvedValue(false);
  return {
    config,
    first,
    other,
    /** wagmi learns the third wallet does not authorise the site, which ends its reconnect. */
    endProbe: () => probe.resolve(false),
  };
}
