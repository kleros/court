import type { Transport } from "viem";
import type { CourtConfig } from "../../core/index.ts";

/**
 * `config` with chain reads that the test can hold, as a slow RPC does: while held, every read waits until release().
 * `config` must carry a test transport (core/testing/rpc-fixture.ts).
 */
export function holdableReads(config: CourtConfig) {
  const transport = config.transport;
  if (transport === undefined) throw new Error("The config has no test transport.");
  let gate: Promise<void> | undefined;
  let open = () => {};
  let waiting = 0;
  const held: CourtConfig = {
    ...config,
    transport: (url, chainId) => {
      const inner = transport(url, chainId);
      return ((parameters: Parameters<Transport>[0]) => {
        const built = inner(parameters);
        const request = (async (args: Parameters<typeof built.request>[0]) => {
          if (gate !== undefined) {
            waiting++;
            await gate;
            waiting--;
          }
          return built.request(args);
        }) as typeof built.request;
        return { ...built, request };
      }) as Transport;
    },
  };
  return {
    config: held,
    /** Reads waiting now. */
    waiting: () => waiting,
    hold() {
      gate = new Promise((resolve) => {
        open = resolve;
      });
    },
    release() {
      gate = undefined;
      open();
    },
  };
}
