// The wallet layer's public surface: AppKit and wagmi set up once per document, the wallet as core takes it, and the
// network switch.
export { createCoreWallet, type CoreWallet, type OpenRequest, type SettledRequest } from "./adapter.ts";
export { createWallet, readOnlyWallet, type ConnectResult, type Wallet, type WalletConnect } from "./setup.ts";
export { networkSwitch, type NetworkSwitch, type SwitchResult } from "./switchChain.ts";
