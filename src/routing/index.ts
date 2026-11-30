// Routing's public surface: the app's routes with the chain rules, the paths the app builds,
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
export { paths } from "./paths.ts";
