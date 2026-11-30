import { act } from "@testing-library/react";
import type { ComponentType } from "react";
import { AppRoutes } from "../../AppRoutes.tsx";
import { createQueryClient, QueryProvider, type QueryClient } from "../../data/index.ts";
import type { AppRoutingProps } from "../../routing/index.ts";
import { Frame } from "../../shell/Frame.tsx";
import { createThemeStore } from "../../shell/theme.ts";
import { ThemeProvider } from "../../shell/ThemeProvider.tsx";
import { ToastHost } from "../../shell/ToastHost.tsx";

/**
 * The app's routes inside the frame and the providers App.tsx puts between the router and the frame, for
 * renderRouting: what App renders, on a MemoryRouter and a test wallet. The QueryClient and the routes may be the
 * test's.
 */
export function framedRoutes(
  queryClient: QueryClient = createQueryClient(),
  Routes: ComponentType<AppRoutingProps> = AppRoutes,
): ComponentType<AppRoutingProps> {
  const theme = createThemeStore(window, undefined);
  return function FramedRoutes({ wallet, storage }: AppRoutingProps) {
    return (
      <QueryProvider client={queryClient}>
        <ThemeProvider store={theme}>
          <ToastHost>
            <Frame wallet={wallet} storage={storage}>
              <Routes wallet={wallet} storage={storage} />
            </Frame>
          </ToastHost>
        </ThemeProvider>
      </QueryProvider>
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
