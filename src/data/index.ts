// The data layer's public surface: core's sessions for the document, the storage core keeps its records in, and the
// chain clock.
export { createChainClock, type ChainClock } from "./chainClock.ts";
export { createServices, type Services } from "./services.ts";
export { browserStorage } from "./storage.ts";
