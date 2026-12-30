import { useNavigate } from "react-router";
import type { CourtChainId } from "../core/index.ts";
import { paths } from "../routing/index.ts";
import { Button } from "../ui/index.ts";

/** The chains PNK can be bought on through the app. */
const BUY_PNK_CHAINS: ReadonlySet<CourtChainId> = new Set([1, 100]);

interface BuyPnkButtonProps {
  readonly chainId: CourtChainId;
  readonly className?: string;
}

/** Opens Buy PNK; nothing on a chain where PNK cannot be bought through the app. */
export function BuyPnkButton({ chainId, className }: BuyPnkButtonProps) {
  const navigate = useNavigate();
  if (!BUY_PNK_CHAINS.has(chainId)) return null;
  return (
    <Button
      variant="secondary"
      text="Buy PNK"
      className={className}
      onPress={() => {
        void navigate(paths.tokens(chainId));
      }}
    />
  );
}
