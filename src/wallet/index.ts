// The wallet layer's public surface: AppKit and wagmi set up once per document and their provider, the wallet as core
// takes it, one press's observer over it, the network switch, Connect presses and the document's one Connect,
// Disconnect, and the wallet as the screens read it.
export { createCoreWallet, type CoreWallet, type OpenRequest, type SettledRequest } from "./adapter.ts";
export { ConnectProvider, useConnect, type ConnectRefusal, type ConnectUnavailable } from "./connectControl.tsx";
export { consumeConnectPress, hasConnectPress, markingConnectPresses } from "./connectPress.ts";
export { disconnectWallet } from "./disconnect.ts";
export { createWallet, readOnlyWallet, type ConnectResult, type Wallet, type WalletConnect } from "./setup.ts";
export { observeSend, type SendEvent, type SendObserver } from "./sendObserver.ts";
export { networkSwitch, useNetworkSwitch, type NetworkSwitch, type SwitchResult } from "./switchChain.ts";
export { useWallet, type WalletState } from "./useWallet.ts";
export { useWalletWaits } from "./walletWaits.ts";
export { WalletProvider } from "./WalletProvider.tsx";
