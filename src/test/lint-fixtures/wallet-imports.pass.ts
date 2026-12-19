// What the wallet layer may import: React, wagmi and its actions, Reown, core through its index, and the settings.
export { useSyncExternalStore } from "react";
export { createConfig } from "wagmi";
export { getAccount } from "wagmi/actions";
export { mainnet } from "@reown/appkit/networks";
export { readClient } from "../../core/index.ts";
export { env } from "../../env.ts";
