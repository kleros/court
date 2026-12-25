import type { ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { EmailNotifications } from "../atlas/index.ts";
import type { CourtChainId } from "../core/index.ts";
import { paths, selectedMenuItem, useFrameChains, type FrameChains, type MenuItem } from "../routing/index.ts";
import {
  CourtLogo,
  FrameLayout,
  HEADER_ICON,
  HeaderPopover,
  MenuLinks,
  SectionBoundary,
  StrokeIcon,
  type MenuLink,
  type MenuLinkComponentProps,
} from "../ui/index.ts";
import { useWallet, type Wallet } from "../wallet/index.ts";
import { useAccountControl } from "./AccountControl.tsx";
import { ChainControl } from "./ChainControl.tsx";
import { ContractWalletWarning } from "./ContractWalletWarning.tsx";
import { reportRenderError } from "./sentry.ts";
import { SiteFooter } from "./SiteFooter.tsx";
import { SiteHeader } from "./SiteHeader.tsx";
import { ThemeButton } from "./ThemeButton.tsx";
import { useTheme } from "./ThemeProvider.tsx";
import { useAtlasResultToasts } from "./ToastHost.tsx";

const MENU: readonly {
  readonly item: MenuItem;
  readonly label: string;
  readonly path: (chainId: CourtChainId) => string;
}[] = [
  { item: "home", label: "Home", path: paths.home },
  { item: "courts", label: "Courts", path: paths.courts },
  { item: "cases", label: "My Cases", path: paths.cases },
];

/** The router's Link as the menu and the logo take it. */
function RouterLink(props: MenuLinkComponentProps) {
  return <Link {...props} />;
}

interface FrameProps {
  readonly wallet: Wallet;
  readonly storage: Storage | undefined;
  /** The routed screen. */
  readonly children: ReactNode;
}

interface HeaderProps extends Omit<FrameProps, "children"> {
  readonly chains: FrameChains;
  /** Connect Wallet or the account plate. */
  readonly account: ReactNode;
  /** The notification settings trigger. */
  readonly mail: ReactNode;
}

function Header({ wallet, storage, chains, account, mail }: HeaderProps) {
  const { pathname } = useLocation();
  const { theme, toggle } = useTheme();
  const selected = selectedMenuItem(pathname);
  // Every link names the header's chain, the one the plate shows, never the address's raw segment.
  const links: MenuLink[] = MENU.map(({ item, label, path }) => ({
    key: item,
    label,
    to: path(chains.headerChain),
    current: selected === item,
  }));
  return (
    <SiteHeader
      logo={<CourtLogo home={{ to: paths.home(chains.headerChain), linkAs: RouterLink }} />}
      nav={<MenuLinks links={links} linkAs={RouterLink} variant="bar" />}
      chain={<ChainControl wallet={wallet} storage={storage} chains={chains} />}
      account={account}
      mail={mail}
      theme={<ThemeButton theme={theme} onToggle={toggle} />}
      menu={
        <HeaderPopover
          trigger={{
            variant: "icon",
            label: "Open menu",
            children: <StrokeIcon name="menu" className={HEADER_ICON} />,
          }}
          label="Menu"
          placement="end"
          width="grid"
        >
          {(close) => <MenuLinks links={links} linkAs={RouterLink} variant="list" onFollow={close} />}
        </HeaderPopover>
      }
    />
  );
}

/**
 * The frame around every screen: the ground, the header with its controls, the banner region, the screen, the footer.
 * The header, the banner and the footer each fail alone, so a crash there never takes the screen with it.
 */
export function Frame({ wallet, storage, children }: FrameProps) {
  const chains = useFrameChains(storage);
  const account = useAccountControl(wallet, storage, chains);
  const shown = useWallet();
  useAtlasResultToasts(shown.kind === "connected" ? shown.address : undefined);
  return (
    <FrameLayout
      header={
        <SectionBoundary failure="The header could not be shown." onError={reportRenderError} className="p-4">
          <Header
            wallet={wallet}
            storage={storage}
            chains={chains}
            account={account.control}
            mail={<EmailNotifications connect={account.popoverConnect} onError={reportRenderError} />}
          />
        </SectionBoundary>
      }
      banner={
        <SectionBoundary failure="A notice could not be shown." onError={reportRenderError}>
          {account.notice}
          <ContractWalletWarning storage={storage} />
        </SectionBoundary>
      }
      footer={
        <SectionBoundary failure="The footer could not be shown." onError={reportRenderError} className="p-4">
          <SiteFooter />
        </SectionBoundary>
      }
    >
      {children}
    </FrameLayout>
  );
}
