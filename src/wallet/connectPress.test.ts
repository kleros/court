import { describe, expect, it } from "vitest";
import { createTestWallet } from "../test/wallet/testWallet.ts";
import { consumeConnectPress, hasConnectPress, markingConnectPresses } from "./connectPress.ts";
import type { ConnectResult } from "./setup.ts";

function connectAnswering(result: ConnectResult) {
  const { config } = createTestWallet();
  const seen: (number | undefined)[] = [];
  const connect = markingConnectPresses(config, {
    hasEmbeddedWallet: () => Promise.resolve(false),
    open: (chainId) => {
      seen.push(chainId);
      // The mark is set before the window opens, so a connection made while it is open counts as the press's.
      expect(hasConnectPress(config)).toBe(true);
      return Promise.resolve(result);
    },
  });
  return { config, connect, seen };
}

describe("Connect presses", () => {
  it("mark the config when the window opens, until the connection is decided", async () => {
    const { config, connect, seen } = connectAnswering({ ok: true });
    expect(hasConnectPress(config)).toBe(false);
    expect(await connect.open(100)).toEqual({ ok: true });
    expect(seen).toEqual([100]);
    expect(hasConnectPress(config)).toBe(true);
    consumeConnectPress(config);
    expect(hasConnectPress(config)).toBe(false);
  });

  for (const reason of ["embedded-wallet", "failed", "not-configured"] as const) {
    it(`leave no mark when no window opens (${reason})`, async () => {
      const { config, connect } = connectAnswering({ ok: false, reason });
      expect(await connect.open(1)).toEqual({ ok: false, reason });
      expect(hasConnectPress(config)).toBe(false);
    });
  }

  it("are kept per config", async () => {
    const first = connectAnswering({ ok: true });
    const second = connectAnswering({ ok: true });
    await first.connect.open(1);
    expect(hasConnectPress(first.config)).toBe(true);
    expect(hasConnectPress(second.config)).toBe(false);
  });
});
