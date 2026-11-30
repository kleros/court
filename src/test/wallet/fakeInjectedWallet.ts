import { numberToHex, type AddEthereumChainParameter } from "viem";

type Listener = (...args: unknown[]) => void;

interface FakeInjectedWalletOptions {
  /** The wallet's accounts. */
  readonly accounts: readonly string[];
  /** Whether the site is already authorised, as after an earlier visit (default false). */
  readonly authorized?: boolean;
  /** The chains the wallet knows; it starts on the first. */
  readonly knownChains: readonly [number, ...number[]];
}

export interface FakeInjectedWallet {
  /** EIP-6963's provider details, as a browser extension announces them. */
  readonly info: { readonly uuid: string; readonly name: string; readonly icon: string; readonly rdns: string };
  /** Every method the page asked the wallet, in order. */
  readonly methods: readonly string[];
  /** Every wallet_addEthereumChain request, whole and as sent. */
  readonly addChainRequests: readonly AddEthereumChainParameter[];
  /** Announces the wallet through EIP-6963 now and on every later request for providers, as an extension does. */
  announce(): void;
}

function providerError(code: number, message: string): Error {
  return Object.assign(new Error(message), { code });
}

/**
 * A browser extension wallet as an EIP-1193 provider, for code that runs on AppKit's own wagmi config: it records every
 * method asked, prompts for nothing (an account request authorises at once), answers wallet_switchEthereumChain for a
 * chain it does not know with 4902 as MetaMask does and records wallet_addEthereumChain, and refuses every other
 * method by name. It reaches no network.
 */
export function createFakeInjectedWallet(options: FakeInjectedWalletOptions): FakeInjectedWallet {
  const { accounts } = options;
  let authorized = options.authorized ?? false;
  const known = new Set<number>(options.knownChains);
  let current: number = options.knownChains[0];
  const methods: string[] = [];
  const addChainRequests: AddEthereumChainParameter[] = [];
  const listeners = new Map<string, Set<Listener>>();
  const emit = (event: string, value: unknown) => {
    for (const listener of listeners.get(event) ?? []) listener(value);
  };
  const moveTo = (chainId: number) => {
    current = chainId;
    emit("chainChanged", numberToHex(chainId));
  };
  const permissions = () => [
    { parentCapability: "eth_accounts", caveats: [{ type: "restrictReturnedAccounts", value: [...accounts] }] },
  ];

  const request = ({ method, params }: { readonly method: string; readonly params?: unknown }): Promise<unknown> => {
    methods.push(method);
    const [parameter] = Array.isArray(params) ? (params as readonly unknown[]) : [];
    switch (method) {
      case "eth_accounts":
        return Promise.resolve(authorized ? [...accounts] : []);
      case "eth_requestAccounts":
        authorized = true;
        return Promise.resolve([...accounts]);
      case "wallet_requestPermissions":
        authorized = true;
        return Promise.resolve(permissions());
      case "eth_chainId":
        return Promise.resolve(numberToHex(current));
      case "wallet_switchEthereumChain": {
        const chainId = Number((parameter as { readonly chainId: string }).chainId);
        if (!known.has(chainId)) return Promise.reject(providerError(4902, "Unrecognized chain."));
        moveTo(chainId);
        return Promise.resolve(null);
      }
      case "wallet_addEthereumChain": {
        const added = parameter as AddEthereumChainParameter;
        // A copy, so the record stays as sent whatever the caller does with the object afterwards.
        addChainRequests.push(structuredClone(added));
        known.add(Number(added.chainId));
        moveTo(Number(added.chainId));
        return Promise.resolve(null);
      }
      default:
        return Promise.reject(providerError(4200, `The fake wallet does not answer ${method}.`));
    }
  };

  const provider = {
    request,
    on(event: string, listener: Listener) {
      const set = listeners.get(event) ?? new Set<Listener>();
      set.add(listener);
      listeners.set(event, set);
      return provider;
    },
    removeListener(event: string, listener: Listener) {
      listeners.get(event)?.delete(listener);
      return provider;
    },
  };

  const info = {
    uuid: "5f2a7c1e-3b8d-4e6a-9c0f-1d2e3f4a5b6c",
    name: "Test Wallet",
    icon: "data:image/svg+xml,<svg/>",
    rdns: "org.example.testwallet",
  };
  const announceProvider = () =>
    window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail: Object.freeze({ info, provider }) }));

  return {
    info,
    methods,
    addChainRequests,
    announce() {
      window.addEventListener("eip6963:requestProvider", announceProvider);
      announceProvider();
    },
  };
}
