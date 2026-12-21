import { act } from "@testing-library/react";
import { useState, type ComponentType } from "react";
import { AppRoutes } from "../../AppRoutes.tsx";
import {
  createAppServices,
  createQueryClient,
  QueryProvider,
  ServicesProvider,
  type QueryClient,
  type Services,
} from "../../data/index.ts";
import type { AppRoutingProps } from "../../routing/index.ts";
import { Frame } from "../../shell/Frame.tsx";
import { reportEmbeddedWallet } from "../../shell/sentry.ts";
import { createThemeStore } from "../../shell/theme.ts";
import { ThemeProvider } from "../../shell/ThemeProvider.tsx";
import { ToastHost } from "../../shell/ToastHost.tsx";
import { ConnectProvider } from "../../wallet/index.ts";

/**
 * The app's routes inside the frame and the providers App.tsx puts around the frame, for renderRouting: what App
 * renders, on a MemoryRouter and a test wallet, with the app's services over that wallet. The QueryClient, the
 * routes and the services may be the test's.
 */
export function framedRoutes(
  queryClient: QueryClient = createQueryClient(),
  Routes: ComponentType<AppRoutingProps> = AppRoutes,
  testServices?: Services,
): ComponentType<AppRoutingProps> {
  const theme = createThemeStore(window, undefined);
  return function FramedRoutes({ wallet, storage }: AppRoutingProps) {
    // The boot makes the document's services once; the test makes them once per render of the app.
    const [services] = useState(() => testServices ?? createAppServices(wallet, storage));
    return (
      <ConnectProvider wallet={wallet} onEmbeddedWallet={reportEmbeddedWallet}>
        <QueryProvider client={queryClient}>
          <ServicesProvider services={services}>
            <ThemeProvider store={theme}>
              <ToastHost>
                <Frame wallet={wallet} storage={storage}>
                  <Routes wallet={wallet} storage={storage} />
                </Frame>
              </ToastHost>
            </ThemeProvider>
          </ServicesProvider>
        </QueryProvider>
      </ConnectProvider>
    );
  };
}

/** react-aria moves focus back to a trigger on the next animation frame after its overlay closes. */
export async function nextFrame(): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
}

/** Whether the element is drawn: neither it nor any ancestor is hidden or has display none. */
export function drawn(element: Element): boolean {
  for (let node: Element | null = element; node !== null; node = node.parentElement)
    if ((node instanceof HTMLElement && node.hidden) || getComputedStyle(node).display === "none") return false;
  return true;
}
