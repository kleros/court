import { useCallback } from "react";
import { Link, useNavigate } from "react-router";
import { KLEROS_FILE_SERVERS, KLEROS_SITES } from "../../routing/index.ts";
import { CreatorLink, type LeavingLinkProps } from "../../safe-content/index.ts";
import type { PageLinkComponentProps } from "../../ui/index.ts";
import { LeavingDialog } from "./LeavingDialog.tsx";

const ORIGINS = { sites: KLEROS_SITES, fileServers: KLEROS_FILE_SERVERS };

/** A link in a court policy that leaves the court: safe content's link policy, its warning the court's dialog. */
export function PolicyLink(props: LeavingLinkProps) {
  return <CreatorLink {...props} origins={ORIGINS} Warning={LeavingDialog} />;
}

/** Shows a path of the app that a policy links to, in the same tab, through the router. */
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
