import { createContext, useContext, type ReactNode } from "react";
import type { Services } from "./services.ts";

const ServicesContext = createContext<Services | undefined>(undefined);

/** Gives the app the document's core sessions, made once by the boot (step 8). */
export function ServicesProvider({
  services,
  children,
}: {
  readonly services: Services;
  readonly children?: ReactNode;
}) {
  return <ServicesContext.Provider value={services}>{children}</ServicesContext.Provider>;
}

/** The document's core sessions, for the screens that send through them. */
export function useServices(): Services {
  const services = useContext(ServicesContext);
  if (services === undefined) throw new Error("useServices needs the ServicesProvider above it.");
  return services;
}
