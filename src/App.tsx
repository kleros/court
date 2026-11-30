import { BrowserRouter } from "react-router";
import { AppRoutes } from "./AppRoutes.tsx";
import { QueryProvider, type QueryClient } from "./data/index.ts";
import { Frame } from "./shell/Frame.tsx";
import { RootErrorBoundary } from "./shell/RootErrorBoundary.tsx";
import type { ThemeStore } from "./shell/theme.ts";
import { ThemeProvider } from "./shell/ThemeProvider.tsx";
import { ToastHost } from "./shell/ToastHost.tsx";
import { WalletProvider, type Wallet } from "./wallet/index.ts";

interface AppProps {
  readonly theme: ThemeStore;
  readonly wallet: Wallet;
  /** The browser's storage, undefined when the browser denies it. */
  readonly storage: Storage | undefined;
  readonly queryClient: QueryClient;
}

/**
 * The app over the objects the boot created once for the document: wagmi's provider outside the QueryClient's, as wagmi
 * documents it, and the router inside both, because routing reads the wallet; the root boundary around everything, so
 * a crash anywhere still leaves the crash screen.
 */
export function App({ theme, wallet, storage, queryClient }: AppProps) {
  return (
    <RootErrorBoundary>
      <WalletProvider wallet={wallet}>
        <QueryProvider client={queryClient}>
          <BrowserRouter>
            <ThemeProvider store={theme}>
              <ToastHost>
                <Frame wallet={wallet} storage={storage}>
                  <AppRoutes wallet={wallet} storage={storage} />
                </Frame>
              </ToastHost>
            </ThemeProvider>
          </BrowserRouter>
        </QueryProvider>
      </WalletProvider>
    </RootErrorBoundary>
  );
}
