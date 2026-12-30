import { afterEach, describe, expect, it, vi } from "vitest";
import { getConnections, reconnect } from "wagmi/actions";
import {
  createReturningTestWallet,
  createReturningTwoWallets,
  createTwoRestoredWallets,
} from "../test/wallet/testWallet.ts";
import { disconnectWallet } from "./disconnect.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("disconnectWallet", () => {
  it("ends every connection wagmi holds in one call, so the app is disconnected", async () => {
    const { config, first, other } = await createTwoRestoredWallets();
    expect(getConnections(config)).toHaveLength(2);
    expect(config.state.current).toBe(first.uid);
    const firstEnds = vi.spyOn(first, "disconnect");
    const otherEnds = vi.spyOn(other, "disconnect");
    await disconnectWallet(config);
    expect(config.state.status).toBe("disconnected");
    expect(getConnections(config)).toEqual([]);
    expect(firstEnds).toHaveBeenCalledTimes(1);
    expect(otherEnds).toHaveBeenCalledTimes(1);
  });

  it("ends the current connection last, so the other wallet never becomes the app's while the call runs", async () => {
    const { config, first, other } = await createTwoRestoredWallets();
    // wagmi's reconnect lists the current connection first, so ending them in its order would end the current one first.
    expect([...config.state.connections.keys()]).toEqual([first.uid, other.uid]);
    const currents: (string | null)[] = [];
    const unsubscribe = config.subscribe(
      (state) => state.current,
      (current) => currents.push(current),
    );
    await disconnectWallet(config);
    unsubscribe();
    expect(currents).not.toContain(other.uid);
    expect(config.state.current).toBeNull();
  });

  it("never rejects, and keeps the app on its own account when the other wallet fails to disconnect", async () => {
    const { config, first, other } = await createTwoRestoredWallets();
    vi.spyOn(other, "disconnect").mockRejectedValue(new Error("The wallet did not answer."));
    await expect(disconnectWallet(config)).resolves.toBeUndefined();
    expect(config.state.status).toBe("connected");
    expect(config.state.current).toBe(first.uid);
    expect(getConnections(config)).toHaveLength(2);
  });
  it("ends the connection wagmi restored while its reconnect at load still checks another wallet", async () => {
    const wallet = await createReturningTestWallet();
    const restoring = reconnect(wallet.config);
    wallet.authorizeRemembered();
    await vi.waitFor(() => {
      expect(wallet.config.state.connections.get(wallet.config.state.current ?? "")?.connector).toBe(wallet.remembered);
    });
    expect(wallet.config.state.status).toBe("reconnecting");
    const ends = vi.spyOn(wallet.remembered, "disconnect");
    await disconnectWallet(wallet.config);
    expect(ends).toHaveBeenCalledTimes(1);
    expect(wallet.config.state.status).toBe("disconnected");
    expect(wallet.config.state.connections.size).toBe(0);
    wallet.endProbe();
    await restoring;
  });

  it("ends both connections wagmi restored while its reconnect at load still checks a third wallet, the current one last", async () => {
    const { config, first, other, endProbe } = await createReturningTwoWallets();
    const restoring = reconnect(config);
    await vi.waitFor(() => {
      expect([...config.state.connections.values()].map(({ connector }) => connector)).toEqual([first, other]);
    });
    expect(config.state.status).toBe("reconnecting");
    expect(config.state.current).toBe(first.uid);
    const firstEnds = vi.spyOn(first, "disconnect");
    const otherEnds = vi.spyOn(other, "disconnect");
    const currents: (string | null)[] = [];
    const unsubscribe = config.subscribe(
      (state) => state.current,
      (current) => currents.push(current),
    );
    await disconnectWallet(config);
    unsubscribe();
    expect(firstEnds).toHaveBeenCalledTimes(1);
    expect(otherEnds).toHaveBeenCalledTimes(1);
    expect(currents).not.toContain(other.uid);
    expect(config.state.status).toBe("disconnected");
    expect(config.state.connections.size).toBe(0);
    endProbe();
    await restoring;
  });
});
