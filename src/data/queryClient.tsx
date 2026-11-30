import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

export type { QueryClient };

/**
 * The document's QueryClient, created once by the boot. Core's reads report failures as values and retry their own
 * transport, so a query never retries; nothing refetches when the window regains focus or the network returns, because
 * each refetch is a round trip to an RPC or a service. Nothing is persisted.
 */
export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false } },
  });
}

/** Gives the app the document's QueryClient. */
export function QueryProvider({ client, children }: { readonly client: QueryClient; readonly children?: ReactNode }) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
