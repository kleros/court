import { BrowserRouter } from "react-router";
import { AppRoutes } from "./AppRoutes.tsx";
import { QueryProvider, ServicesProvider, type QueryClient, type Services } from "./data/index.ts";
import { Frame } from "./shell/Frame.tsx";
import { RootErrorBoundary } from "./shell/RootErrorBoundary.tsx";
import { reportEmbeddedWallet } from "./shell/sentry.ts";
import type { ThemeStore } from "./shell/theme.ts";
import { ThemeProvider } from "./shell/ThemeProvider.tsx";
import { ToastHost } from "./shell/ToastHost.tsx";
import { ConnectProvider, WalletProvider, type Wallet } from "./wallet/index.ts";

interface AppProps {
  readonly theme: ThemeStore;
  readonly wallet: Wallet;
  /** The browser's storage, undefined when the browser denies it. */
  readonly storage: Storage | undefined;
  /** Core's sessions for the document: every send goes through them. */
  readonly services: Services;
  readonly queryClient: QueryClient;
}

/**
 * The app over the objects the boot created once for the document: wagmi's provider outside the QueryClient's, as wagmi
 * documents it, with the document's one Connect inside it; core's sessions inside the QueryClient's; the router inside
 * all of them, because routing reads the wallet; the root boundary around everything, so a crash anywhere still leaves
 * the crash screen.
 */
export function App({ theme, wallet, storage, services, queryClient }: AppProps) {
  return (
    <RootErrorBoundary>
      <WalletProvider wallet={wallet}>
        <ConnectProvider wallet={wallet} onEmbeddedWallet={reportEmbeddedWallet}>
          <QueryProvider client={queryClient}>
            <ServicesProvider services={services}>
              <BrowserRouter>
                <ThemeProvider store={theme}>
                  <ToastHost>
                    <Frame wallet={wallet} storage={storage}>
                      <AppRoutes wallet={wallet} storage={storage} />
                    </Frame>
                  </ToastHost>
                </ThemeProvider>
              </BrowserRouter>
            </ServicesProvider>
          </QueryProvider>
        </ConnectProvider>
      </WalletProvider>
    </RootErrorBoundary>
  );
}
