import { Spinner, cn } from "@kleros/ui-components-library/kit";
import { Menu, MenuItem, MenuTrigger, Popover } from "react-aria-components";
import { POPOVER_SURFACE } from "../HeaderPopover/index.ts";
import { HeaderTrigger } from "../HeaderTrigger/index.ts";

export interface ChainMenuItem {
  readonly chainId: number;
  readonly label: string;
}

export interface ChainMenuProps {
  /** The chain the header names, by its short name. */
  label: string;
  /** The chains a press can move to. */
  items: readonly ChainMenuItem[];
  /** A switch the wallet still has to confirm: the plate is busy and not pressable. */
  isPending: boolean;
  /** Not pressable, while the wallet's state is still being settled. */
  isDisabled?: boolean;
  /** Called with the chain pressed. */
  onSelect: (chainId: number) => void;
  /** Extra classes for the plate, merged last. */
  className?: string;
}

/**
 * The chain plate and the menu it opens: react-aria's MenuTrigger and Menu, so arrows move between the chains and Enter
 * picks one. The menu hangs 4 px under the plate, left edges together, at least as wide as the plate.
 */
export function ChainMenu({
  label,
  items,
  isPending,
  isDisabled = false,
  onSelect,
  className,
}: Readonly<ChainMenuProps>) {
  return (
    <MenuTrigger>
      {/* Named by the chain it shows, so the name a user hears or speaks is the text on the plate. */}
      <HeaderTrigger variant="plate" isBusy={isPending} isDisabled={isDisabled} className={className}>
        <span aria-hidden="true" className="bg-klerosUIComponentsSuccess size-2 shrink-0 rounded-full" />
        <span className="min-w-0 truncate">{label}</span>
        {isPending ? (
          <Spinner size={12} label="Switching network" className="ml-auto" />
        ) : (
          <svg
            viewBox="0 0 12 12"
            aria-hidden="true"
            focusable="false"
            className={cn(
              "stroke-klerosUIComponentsPrimaryText ml-auto size-3 shrink-0 fill-none",
              "motion-safe:transition-transform group-aria-expanded:rotate-180",
            )}
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M2.5 4.5L6 8l3.5-3.5" />
          </svg>
        )}
      </HeaderTrigger>
      <Popover
        placement="bottom start"
        offset={4}
        containerPadding={16}
        className={cn(POPOVER_SURFACE, "min-w-(--trigger-width)")}
      >
        <Menu
          className="py-1 outline-none"
          onAction={(key) => {
            onSelect(Number(key));
          }}
        >
          {items.map((item) => (
            <MenuItem
              key={item.chainId}
              id={item.chainId}
              className={cn(
                "flex min-h-10 cursor-pointer items-center px-4 py-2 text-sm font-semibold whitespace-nowrap outline-none max-sm:min-h-12",
                "data-focused:bg-klerosUIComponentsMediumBlue data-hovered:bg-klerosUIComponentsMediumBlue",
              )}
            >
              {item.label}
            </MenuItem>
          ))}
        </Menu>
      </Popover>
    </MenuTrigger>
  );
}
