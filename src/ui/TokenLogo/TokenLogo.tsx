import { cn } from "@kleros/ui-components-library/kit";
import crystal from "./crystal.svg";
import stBadge from "./stBadge.svg";

/** The badge that tells a token from PNK, drawn in the crystal's coordinates. */
const BADGES = { PNK: undefined, stPNK: stBadge };

export interface TokenLogoProps {
  token: keyof typeof BADGES;
  /** Extra classes, merged last. */
  className?: string;
}

/** A token's logo, 32 px, for beside the token's name: it is decorative and has no name of its own. */
export function TokenLogo({ token, className }: Readonly<TokenLogoProps>) {
  const badge = BADGES[token];
  return (
    <span className={cn("relative inline-block size-8 flex-none", className)}>
      <img src={crystal} alt="" className="size-full" />
      {badge !== undefined && <img src={badge} alt="" className="absolute inset-0 size-full" />}
    </span>
  );
}
