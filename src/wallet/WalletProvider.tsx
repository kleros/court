import type { ReactNode } from "react";
import { WagmiProvider } from "wagmi";
import type { Wallet } from "./setup.ts";

/** wagmi over the document's wallet config, as createWallet made it once. */
export function WalletProvider({ wallet, children }: { readonly wallet: Wallet; readonly children?: ReactNode }) {
  return <WagmiProvider config={wallet.config}>{children}</WagmiProvider>;
}
