import { useCallback } from "react";
import { Link, useNavigate } from "react-router";
import { KLEROS_FILE_SERVERS, KLEROS_SITES } from "../routing/index.ts";
import { CreatorLink, type LeavingLinkProps } from "../safe-content/index.ts";
import { LeavingDialog, StrokeIcon, type PageLinkComponentProps } from "../ui/index.ts";

const ORIGINS = { sites: KLEROS_SITES, fileServers: KLEROS_FILE_SERVERS };

/**
 * A link in creator text (a court policy, a case description) that leaves the court: safe content's link policy, its
 * warning the court's dialog.
 */
export function PolicyLink({ icon, children, ...link }: LeavingLinkProps) {
  return (
    <CreatorLink {...link} origins={ORIGINS} Warning={LeavingDialog}>
      {icon !== undefined && <StrokeIcon name={icon} className="size-4" />}
      {children}
    </CreatorLink>
  );
}

/** Shows a path of the app that creator text links to, in the same tab, through the router. */
export function usePolicyNavigate(): (to: string) => void {
  const navigate = useNavigate();
  return useCallback(
    (to: string) => {
      void navigate(to);
    },
    [navigate],
  );
}

/** The router's Link as PageLink takes it. */
export function RouterLink(props: PageLinkComponentProps) {
  return <Link {...props} />;
}
