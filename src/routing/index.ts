// Routing's public surface: the app's routes with the chain rules, the paths the app builds, the chains the frame names
// and the same page on another chain, the subject a page reads for, the menu item a page selects, the chain a later
// visit without a wallet opens on, the email confirmation link held for the page that confirms it, and the Kleros sites
// and file servers that links in creator text are judged by (the file servers are also in the app's connect-src).
export {
  createAppRoutes,
  type AppPages,
  type AppRoutingProps,
  type CasePageProps,
  type EmailConfirmationPageProps,
  type JoinCourtPageProps,
  type PageProps,
} from "./AppRouting.tsx";
export { captureEmailConfirmation, startEmailConfirmation } from "./emailConfirmation.ts";
export { writeFallbackChain } from "./fallbackChain.ts";
export { KLEROS_FILE_SERVERS, KLEROS_SITES } from "./klerosHosts.ts";
export { selectedMenuItem, type MenuItem } from "./menuItem.ts";
export { samePageOn, useFrameChains, useSubject, type FrameChains, type Subject } from "./pageChain.ts";
export { paths } from "./paths.ts";
