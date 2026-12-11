import { useState, type ComponentProps, type ErrorInfo, type ReactNode } from "react";
import { GENERAL_COURT, stakeTokenId } from "../../core/index.ts";
import {
  courtName,
  useCourtParams,
  useCourtTree,
  useCourtTreeLevels,
  usePolicies,
  usePolicy,
  type CourtPolicy,
  type CourtTree,
  type ReadSubject,
  type SectionData,
  type TreeCourt,
} from "../../data/index.ts";
import { paths, useSubject, type JoinCourtPageProps as RoutedProps } from "../../routing/index.ts";
import {
  AmountText,
  ConnectButton,
  DropdownCascader,
  HelpTooltip,
  nativeUnit,
  PageHead,
  PageLink,
  PolicySection,
  QueryState,
  ScreenPage,
  Skeleton,
  Stack,
  TermsBand,
} from "../../ui/index.ts";
import { useConnect, useWallet } from "../../wallet/index.ts";
import { numberedCourt } from "./courtLabel.ts";
import { PolicyLink, RouterLink, usePolicyNavigate } from "./links.tsx";
import { useStakePress } from "./stakePress.tsx";
import { useStakeWindow } from "./stakeWindow.tsx";

export interface JoinCourtPageProps extends RoutedProps {
  /** Reports a section that failed to draw, once; injected, so pages import no reporting code. */
  readonly onError: (error: unknown, errorInfo: ErrorInfo) => void;
}

type PickerItems = ComponentProps<typeof DropdownCascader>["items"];

/** How the links of the page's policy texts open (PolicySection's link props). */
type TextLinks = Pick<ComponentProps<typeof PolicySection>, "onNavigate" | "LeavingLink" | "onError">;

/**
 * The picker's popover: the PrimaryBlue edge, and from 900 px a width that stays inside the window (the part is as wide
 * as all its open columns there, four of them about 960 px): at most 768 px up to 1280 px and the part's own 1152 px
 * from there, each under the window's width less the 12 px the popover keeps from each side, so it moves left to fit
 * and its columns scroll inside it, its Select button on screen.
 */
const PICKER_CLASS = "border-klerosUIComponentsPrimaryBlue lg:max-w-3xl xl:max-w-6xl";

/** KlerosLiquid's ALPHA_DIVISOR: a court's alpha is in basis points of its min stake. */
const ALPHA_DIVISOR = 10_000n;

/** Past this many characters of Required Skills, description and summary together, Stake shows again at the end. */
const LONG_TEXT = 1_000;

const POLICY_ERROR = "The court policy could not load.";

const VOTES_HELP = {
  hidden: "Jurors in this court must commit their vote first and reveal it later.",
  public: "Jurors in this court cast their vote in a single step, visible to others.",
};

/**
 * Each court's place in the tree: the court above it (by the walk's first listing) and its subcourts there. On the walk's
 * first whole levels (useCourtTreeLevels) a court's place is the one the whole tree gives it: the walk is breadth first,
 * so the court that first lists it is on the level above.
 */
function treePlaces(tree: CourtTree) {
  const parent = new Map<bigint, bigint>();
  const children = new Map<bigint, bigint[]>();
  const known = new Set(tree.courts.map((court) => court.id));
  for (const court of tree.courts) {
    const own: bigint[] = [];
    for (const child of court.children)
      if (known.has(child) && child !== GENERAL_COURT && !parent.has(child)) {
        parent.set(child, court.id);
        own.push(child);
      }
    children.set(court.id, own);
  }
  return { parent, children };
}

/** The courts above `courtId`, the General Court first. */
function pathAbove(parent: ReadonlyMap<bigint, bigint>, courtId: bigint): bigint[] {
  const above: bigint[] = [];
  for (let id = parent.get(courtId); id !== undefined; id = parent.get(id)) above.unshift(id);
  return above;
}

/**
 * The picker's items: the whole tree under the General Court, ids as strings (the part never expands a key of 0), and
 * no children on a court without subcourts (the part draws a chevron on an empty list). Each court shows once.
 */
function pickerItems(
  children: ReadonlyMap<bigint, readonly bigint[]>,
  label: (courtId: bigint) => string,
): PickerItems {
  const item = (courtId: bigint): PickerItems[number] => {
    const below = children.get(courtId) ?? [];
    const id = courtId.toString();
    return { id, itemValue: id, label: label(courtId), ...(below.length > 0 ? { children: below.map(item) } : {}) };
  };
  return [item(GENERAL_COURT)];
}

/** Stake with a wallet: opens the page's stake window on the picked court (on Gnosis once the tokens say so). */
function StakeControl({ onStake }: { readonly onStake: () => void }) {
  const press = useStakePress(useSubject(), onStake);
  return (
    <Stack gap={2}>
      {press.button}
      {press.failure}
    </Stack>
  );
}

/**
 * A Stake place: Connect Wallet without a wallet, Stake with one. The one at the end of a long text closes the card
 * under a hairline, at the text's left edge.
 */
function StakePlace({ atEnd = false, onStake }: { readonly atEnd?: boolean; readonly onStake: () => void }) {
  const wallet = useWallet();
  const connect = useConnect();
  const subject = useSubject();
  const control =
    wallet.kind === "connected" ? (
      <StakeControl onStake={onStake} />
    ) : (
      <ConnectButton busy={connect.busy} isDisabled={connect.disabled} onPress={() => connect.press(subject.chainId)} />
    );
  return atEnd ? (
    <div className="border-klerosUIComponentsStroke border-t px-4 py-4 sm:px-6">
      <div className="xl:ml-16">{control}</div>
    </div>
  ) : (
    <div className="px-4 py-4 sm:px-6">{control}</div>
  );
}

/** The policy's texts that are shown, in order: Required Skills apart, then description and summary. */
function policyTexts(policy: CourtPolicy | undefined) {
  if (policy?.kind !== "loaded") return { skills: "", texts: [] };
  const texts = (["description", "summary"] as const).flatMap((id) => {
    const text = policy[id];
    return text === undefined || text === "" ? [] : [{ id, text }];
  });
  return { skills: policy.requiredSkills ?? "", texts };
}

/**
 * The picked court: its terms (they wait only for the tree walk to find the court, and its own parameters), the
 * Stake place once they show, Required Skills and the Court Policy (they wait only for its own policy), and Stake again
 * after a long text.
 */
function PickedCourt({
  subject,
  courtId,
  policyUri,
  openedAt,
  above,
  links,
  onStake,
}: {
  readonly subject: ReadSubject;
  readonly courtId: bigint;
  /** Its policy address from the tree walk ("" for none). */
  readonly policyUri: string;
  /** When the page opened (usePolicy's openedAt). */
  readonly openedAt: number;
  /** The courts above it, the General Court first, with their names (none for one still loading). */
  readonly above: ComponentProps<typeof TermsBand>["partOf"];
  readonly links: TextLinks;
  /** Opens the page's stake window on a court. */
  readonly onStake: (courtId: bigint) => void;
}) {
  const params = useCourtParams(subject, courtId, "The court terms could not load.");
  const stake = () => {
    onStake(courtId);
  };
  const policy = usePolicy(subject, policyUri, POLICY_ERROR, openedAt);
  const token = stakeTokenId(subject.chainId);
  const unit = nativeUnit(subject.chainId);
  const { skills, texts } = policyTexts(policy.data);
  const long = skills.length + texts.reduce((length, { text }) => length + text.length, 0) > LONG_TEXT;

  return (
    <>
      <QueryState
        isLoading={params.isPending}
        isPending={params.isPending}
        isError={params.isError}
        data={params.data}
        onRetry={params.onRetry}
        errorTitle={params.errorTitle}
        isEmpty={() => false}
        loading={<TermsLoading />}
      >
        {({ minStake, alpha, hiddenVotes, feeForJuror }) => (
          <>
            <TermsBand
              faces={[
                { label: "Min Stake", value: <AmountText value={minStake} symbol={token} fractionDigits={0} /> },
                {
                  label: "Stake per vote",
                  value: <AmountText value={(minStake * alpha) / ALPHA_DIVISOR} symbol={token} fractionDigits={0} />,
                },
                {
                  label: "Votes",
                  value: (
                    <span className="font-semibold">
                      <HelpTooltip text={hiddenVotes ? VOTES_HELP.hidden : VOTES_HELP.public}>
                        {hiddenVotes ? "Hidden" : "Public"}
                      </HelpTooltip>
                    </span>
                  ),
                },
                {
                  label: "Reward per coherent vote",
                  value: <AmountText value={feeForJuror} symbol={unit.symbol} fractionDigits={unit.rewardDigits} />,
                },
              ]}
              partOf={above}
            />
            <StakePlace onStake={stake} />
          </>
        )}
      </QueryState>
      {skills !== "" && (
        <PolicySection icon="skills" title="Required Skills" texts={[{ id: "skills", text: skills }]} {...links} />
      )}
      <PolicyText policy={policy} texts={texts} links={links} />
      {long && params.data !== undefined && <StakePlace atEnd onStake={stake} />}
    </>
  );
}

/**
 * The Court Policy section: Skeleton rows while the policy loads; its failure block with Retry when it could not be
 * downloaded; description then summary when it has either; no section for a court with no policy text or a broken file.
 */
function PolicyText({
  policy,
  texts,
  links,
}: {
  readonly policy: SectionData<CourtPolicy>;
  readonly texts: NonNullable<ComponentProps<typeof PolicySection>["texts"]>;
  readonly links: TextLinks;
}) {
  const shown = policy.data === undefined || texts.length > 0;
  if (!shown) return null;
  return (
    <PolicySection icon="document" title="Court Policy" texts={texts} {...links}>
      {policy.data === undefined ? (
        <QueryState
          isLoading={policy.isPending}
          isPending={policy.isPending}
          isError={policy.isError}
          data={undefined}
          onRetry={policy.onRetry}
          errorTitle={policy.errorTitle}
        >
          {() => null}
        </QueryState>
      ) : undefined}
    </PolicySection>
  );
}

/** The terms' place while they load: no Stake place until the figures are there. */
function TermsLoading() {
  return (
    <div className="bg-klerosUIComponentsMediumPurple px-4 py-4 sm:px-6 lg:min-h-22">
      <Skeleton count={2} className="my-2 h-6 max-w-md" />
    </div>
  );
}

/**
 * Join a Court: the head with the way back and the court picker (the library's cascader with the chain's whole tree,
 * shown once the tree is read and every court's name has settled, then kept on that chain), then the picked court. The court is the one the
 * address names when the tree has it, else the General Court; "Select" in the picker puts it in the address. The picked
 * court shows as soon as the tree walk has found it; the General Court in place of a court the address names only once
 * the whole tree is read, as a deeper level may hold that court. If the tree cannot be read, its failure with Retry and
 * nothing else.
 */
export function JoinCourtPage({ chainLabel, courtId, selectCourt, onError }: Readonly<JoinCourtPageProps>) {
  const subject = useSubject();
  const stakeWindow = useStakeWindow();
  const onNavigate = usePolicyNavigate();
  const links: TextLinks = { onNavigate, LeavingLink: PolicyLink, onError };
  // A policy the tree walk downloads gets its one automatic retry inside that download; one that failed since the page
  // opened is not downloaded again when the picker's names or the picked court mount (usePolicies, usePolicy).
  const [openedAt] = useState(() => Date.now());
  const tree = useCourtTree(subject, "The courts could not load.");
  const levels = useCourtTreeLevels(subject);
  const names = usePolicies(subject, tree.data?.courts.map((court) => court.policyUri) ?? [], POLICY_ERROR, openedAt);
  // The courts known so far: the whole tree once read, else the walk's levels read until now.
  const known: readonly TreeCourt[] = tree.data?.courts ?? levels;
  const knownPlaces = treePlaces({ courts: known });
  const places = tree.data === undefined ? undefined : knownPlaces;
  // The address's court once the walk has found it; the General Court for one the whole tree does not have; undefined
  // while the walk may still find it.
  let picked: bigint | undefined;
  if (known.some((court) => court.id === courtId)) picked = courtId;
  else if (tree.data !== undefined) picked = GENERAL_COURT;
  const uriOf = (id: bigint) => known.find((court) => court.id === id)?.policyUri ?? "";
  const nameOf = (id: bigint) => {
    const policy = names.byUri.get(uriOf(id));
    return policy === undefined ? undefined : courtName(id, policy);
  };

  // The field waits for the tree and then, the first time on a chain, for every court's name; it fails only with the
  // tree (a name that fails is "Court #<id>"), and a failed refetch keeps the loaded tree. Once shown on the chain it
  // stays, so a name downloaded again (Retry, or a new policy address in the tree read again) never takes the field,
  // or its open popover, away: that court is "Court #<id>" until its name arrives.
  const [shownOn, setShownOn] = useState<ReadSubject["chainId"]>();
  if (places !== undefined && names.settled && shownOn !== subject.chainId) setShownOn(subject.chainId);
  const namesReady = names.settled || shownOn === subject.chainId;
  const fieldLoading = places === undefined ? tree.isPending : !namesReady;
  const field = (
    <QueryState
      isLoading={fieldLoading}
      isPending={fieldLoading}
      isError={tree.isError && tree.data === undefined}
      data={namesReady ? places : undefined}
      onRetry={tree.onRetry}
      errorTitle={tree.errorTitle}
      isEmpty={() => false}
      loading={<FieldLoading />}
    >
      {({ children }) => (
        <DropdownCascader
          label="Court"
          items={pickerItems(children, (id) => nameOf(id) ?? numberedCourt(id))}
          // The field shows only with the whole tree, so the court is picked by then.
          selectedKey={(picked ?? GENERAL_COURT).toString()}
          callback={(item) => {
            selectCourt(BigInt(String(item.itemValue)));
          }}
          dropdownClassName={PICKER_CLASS}
        />
      )}
    </QueryState>
  );
  // The picked court once the walk has found it; its places until then; nothing beside the tree's failure (a failed walk
  // leaves no levels, so no court is picked then).
  let lower: ReactNode;
  if (picked !== undefined)
    lower = (
      <PickedCourt
        key={`${String(subject.chainId)} ${picked.toString()}`}
        subject={subject}
        courtId={picked}
        policyUri={uriOf(picked)}
        openedAt={openedAt}
        above={pathAbove(knownPlaces.parent, picked).map((id) => ({ id: id.toString(), name: nameOf(id) }))}
        links={links}
        onStake={stakeWindow.open}
      />
    );
  else if (!tree.isError)
    lower = (
      <>
        <TermsLoading />
        <PolicySection icon="document" title="Court Policy" {...links}>
          <Skeleton count={3} />
        </PolicySection>
      </>
    );

  return (
    <ScreenPage>
      <PageHead
        title="Join a Court"
        chain={chainLabel}
        actions={
          <PageLink to={paths.courts(subject.chainId)} linkAs={RouterLink} variant="back">
            Back to Courts
          </PageLink>
        }
        below={field}
        lower={lower}
        compactOnPhone
      >
        <p>Select a court and stake PNK</p>
      </PageHead>
      {stakeWindow.window}
    </ScreenPage>
  );
}

/** The field's place while the tree or a court's name loads. */
function FieldLoading() {
  return (
    <Stack gap={1}>
      <span className="text-sm">Court</span>
      <Skeleton className="h-11 w-60 max-w-full" />
    </Stack>
  );
}
