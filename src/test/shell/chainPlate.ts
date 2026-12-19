import { screen, within } from "@testing-library/react";
import { chainShortName, courtChainIds } from "../../core/index.ts";

/** A name that starts with a court chain's short name: the plate's text, which a waiting switch's spinner label follows. */
const PLATE_NAME = new RegExp(`^(${courtChainIds.map(chainShortName).join("|")})`);

/** The header's chain plate, which is named by the chain it shows. */
export function chainPlate(): HTMLElement {
  return within(screen.getByRole("banner")).getByRole("button", { name: PLATE_NAME });
}
