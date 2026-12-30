import type { Config } from "wagmi";
import { disconnect } from "wagmi/actions";

/**
 * Ends every connection wagmi holds, one per wallet that allows the site: wagmi's disconnect ends one connection and
 * makes the first one left the app's, so ending only the current one would leave the app on another wallet. The other
 * connections end first, each by its connector, so with two wallets the other never becomes the app's on the way; the
 * current one ends last with no connector named, so wagmi ends the connection current at that moment. The connections
 * are read from wagmi's state, the map its disconnect works on: while wagmi's reconnect at load still runs, its
 * getConnections list is the one from before the load, which can lack the connections it restored or hold the stored
 * connectors that cannot be disconnected. The wallet may still authorise the site; the app stays disconnected until the
 * next Connect press. Never rejects: when a connector fails to disconnect, the app keeps its current account, so the
 * account plate stays and the user can press again.
 */
export async function disconnectWallet(config: Config): Promise<void> {
  const { connections, current } = config.state;
  try {
    // A copy: wagmi's disconnect deletes from the map it reads, then replaces it.
    for (const { connector } of [...connections.values()])
      if (connector.uid !== current) await disconnect(config, { connector });
    await disconnect(config);
  } catch {
    // wagmi keeps the connection it could not end. Stopping here keeps the current one too, so the app stays on the
    // user's own account rather than moving to the wallet that failed.
  }
}
