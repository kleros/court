import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { BrowserRouter } from "react-router";
import { WagmiProvider } from "wagmi";
import { AppRoutes } from "./AppRoutes.tsx";
import type { Wallet } from "./wallet/index.ts";

interface AppProps {
  readonly wallet: Wallet;
  /** The browser's storage, undefined when the browser denies it. */
  readonly storage: Storage | undefined;
  readonly queryClient: QueryClient;
}

/** The app over the objects main.tsx created once for the document. */
export function App({ wallet, storage, queryClient }: AppProps) {
  return (
    <WagmiProvider config={wallet.config}>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <header className="flex items-center justify-between gap-4 p-4">
            <h1 className="text-xl font-semibold">Kleros Court</h1>
            {wallet.canConnect && <appkit-button />}
          </header>
          <AppRoutes wallet={wallet} storage={storage} />
        </BrowserRouter>
      </QueryClientProvider>
    </WagmiProvider>
  );
}
