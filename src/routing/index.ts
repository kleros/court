// Routing's public surface: the app's routes with the chain rules, the paths the app builds, the chains the frame names
// and the same page on another chain, the menu item a page selects, the chain a later visit without a wallet opens on,
// and the email confirmation link held for the page that confirms it.
export {
  createAppRoutes,
  type AppPages,
  type AppRoutingProps,
  type CasePageProps,
  type EmailConfirmationPageProps,
  type PageProps,
} from "./AppRouting.tsx";
export { captureEmailConfirmation, startEmailConfirmation } from "./emailConfirmation.ts";
export { writeFallbackChain } from "./fallbackChain.ts";
export { selectedMenuItem, type MenuItem } from "./menuItem.ts";
export { samePageOn, useFrameChains, type FrameChains } from "./pageChain.ts";
export { paths } from "./paths.ts";
