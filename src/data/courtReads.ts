import { skipToken, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  GENERAL_COURT,
  loadPolicy,
  readCourtCardStake,
  readCourtParams,
  readJurorCourts,
  readPolicyUri,
  readSubcourt,
  type CourtChainId,
  type CourtCardStake,
  type CourtConfig,
  type CourtParams,
  type JurorCourts,
  type PolicyLoad,
} from "../core/index.ts";
import { courtConfig } from "../env.ts";
import { queryKey } from "./queryKeys.ts";
import { LIVE, readableAccount, STATIC, STRUCTURE, unlessCancelled } from "./readRules.ts";
import { sectionData, type SectionData } from "./sectionData.ts";

/**
 * Whose data a page reads: the page's chain and the connected account, as routing's useSubject gives them. Pages pass
 * it to every hook here.
 */
export interface ReadSubject {
  readonly chainId: CourtChainId;
  readonly account: `0x${string}` | undefined;
}

/**
 * The connected juror's courts and totals as the Courts page lists them (core readJurorCourts: both court lists and both
 * totals at one block); live; no read without an account.
 */
export function useJuror(subject: ReadSubject, errorTitle: string): SectionData<JurorCourts> {
  const account = readableAccount(subject.account);
  const query = useQuery({
    queryKey: queryKey("juror", subject.chainId, account),
    queryFn: ({ signal }) =>
      unlessCancelled(signal, readJurorCourts(courtConfig, subject.chainId, account as `0x${string}`)),
    enabled: account !== undefined,
    ...LIVE,
  });
  return sectionData(query, errorTitle);
}

/**
 * The connected juror's stake in each court, in their order, as its card uses it (core readCourtCardStake: the shown
 * stake, the applied stake and the phase, at one block); live; no read without an account.
 */
export function useCourtCardStakes(
  subject: ReadSubject,
  courtIds: readonly bigint[],
  errorTitle: string,
): readonly SectionData<CourtCardStake>[] {
  const account = readableAccount(subject.account);
  const queries = useQueries({
    queries: courtIds.map((courtId) => ({
      queryKey: queryKey("court-stake", subject.chainId, account, courtId),
      queryFn: ({ signal }: { readonly signal: AbortSignal }) =>
        unlessCancelled(signal, readCourtCardStake(courtConfig, subject.chainId, account as `0x${string}`, courtId)),
      enabled: account !== undefined,
      ...LIVE,
    })),
  });
  return queries.map((query) => sectionData(query, errorTitle));
}

const courtParamsQuery = (subject: ReadSubject, courtId: bigint) => ({
  queryKey: queryKey("court-params", subject.chainId, undefined, courtId),
  queryFn: ({ signal }: { readonly signal: AbortSignal }) =>
    unlessCancelled(signal, readCourtParams(courtConfig, subject.chainId, courtId)),
  ...LIVE,
});

/** One court's parameters (core readCourtParams): the same for every account, and live (governance changes them). */
export function useCourtParams(subject: ReadSubject, courtId: bigint, errorTitle: string): SectionData<CourtParams> {
  return sectionData(useQuery(courtParamsQuery(subject, courtId)), errorTitle);
}

/** useCourtParams of each court, in their order. */
export function useCourtsParams(
  subject: ReadSubject,
  courtIds: readonly bigint[],
  errorTitle: string,
): readonly SectionData<CourtParams>[] {
  const queries = useQueries({ queries: courtIds.map((courtId) => courtParamsQuery(subject, courtId)) });
  return queries.map((query) => sectionData(query, errorTitle));
}

const policyUriQuery = (subject: ReadSubject, courtId: bigint) => ({
  queryKey: queryKey("policy-uri", subject.chainId, undefined, courtId),
  queryFn: ({ signal }: { readonly signal: AbortSignal }) =>
    unlessCancelled(signal, readPolicyUri(courtConfig, subject.chainId, courtId)),
  ...LIVE,
});

/** One court's policy address as stored, "" for none (core readPolicyUri); live. */
export function useCourtPolicyUri(subject: ReadSubject, courtId: bigint, errorTitle: string): SectionData<string> {
  return sectionData(useQuery(policyUriQuery(subject, courtId)), errorTitle);
}

/** useCourtPolicyUri of each court, in their order. */
export function useCourtPolicyUris(
  subject: ReadSubject,
  courtIds: readonly bigint[],
  errorTitle: string,
): readonly SectionData<string>[] {
  const queries = useQueries({ queries: courtIds.map((courtId) => policyUriQuery(subject, courtId)) });
  return queries.map((query) => sectionData(query, errorTitle));
}

/** One court of the tree: its subcourts in contract order and its policy address ("" for none). */
export interface TreeCourt {
  readonly id: bigint;
  readonly children: readonly bigint[];
  readonly policyUri: string;
}

/** Every court of a chain, parents before their children. */
export interface CourtTree {
  readonly courts: readonly TreeCourt[];
}

/**
 * Every court of a chain from the General Court down through each court's subcourts, breadth first, one level at a
 * time: per court its subcourts and its policy address (two chain reads), every court of a level at once. A court listed
 * twice is read once. Any failed read fails the whole tree, because a court shown without its subcourts would hide
 * them. A cancelled walk stops after its current level. `onLevel` gets each level's courts as soon as they are read.
 */
async function readCourtStructure(
  config: CourtConfig,
  chainId: CourtChainId,
  signal: AbortSignal,
  onLevel: (courts: readonly TreeCourt[]) => void,
): Promise<CourtTree> {
  const courts: TreeCourt[] = [];
  const seen = new Set<bigint>([GENERAL_COURT]);
  let level: readonly bigint[] = [GENERAL_COURT];
  while (level.length > 0) {
    const read = await unlessCancelled(
      signal,
      Promise.all(
        level.map(async (id) => {
          const [subcourt, policyUri] = await Promise.all([
            readSubcourt(config, chainId, id),
            readPolicyUri(config, chainId, id),
          ]);
          return { id, children: subcourt.children, policyUri };
        }),
      ),
    );
    courts.push(...read);
    onLevel(read);
    level = read.flatMap((court) => court.children).filter((id) => !seen.has(id) && Boolean(seen.add(id)));
  }
  return { courts };
}

/**
 * The chain's whole court tree (readCourtStructure); read again every 10 minutes while the page is visible, as
 * governance adds courts and changes policy addresses. Each policy file the walk finds is requested as soon as its
 * level is read, so no file waits for the walk's deeper levels; a walk starts no download for a policy whose query
 * the cache already holds on this chain. The courts read so far are useCourtTreeLevels'.
 */
export function useCourtTree(subject: ReadSubject, errorTitle: string): SectionData<CourtTree> {
  const client = useQueryClient();
  const query = useQuery({
    queryKey: queryKey("court-tree", subject.chainId, undefined),
    queryFn: async ({ signal }) => {
      const levels = queryKey("court-tree-levels", subject.chainId, undefined);
      // What this walk last wrote, as the cache holds it (the cache may keep an equal earlier value in its place).
      let shown: readonly TreeCourt[] = [];
      const show = (courts: readonly TreeCourt[]) => {
        shown = client.setQueryData<readonly TreeCourt[]>(levels, courts) ?? courts;
      };
      show([]);
      try {
        return await readCourtStructure(courtConfig, subject.chainId, signal, (courts) => {
          const read = [...shown, ...courts];
          // The last level's courts come with the whole tree as the walk ends: showing them here as well would draw the
          // page once more for nothing.
          const ids = new Set(read.map((court) => court.id));
          if (courts.some((court) => court.children.some((id) => !ids.has(id)))) show(read);
          for (const { policyUri } of courts) {
            const policy = policyQuery(subject, policyUri);
            if (policyUri !== "" && client.getQueryState(policy.queryKey) === undefined)
              void client.prefetchQuery(policy);
          }
        });
      } catch (error) {
        // A failed or cancelled walk takes back the courts it showed, unless a newer walk has written since.
        if (client.getQueryData(levels) === shown) show([]);
        throw error;
      }
    },
    ...STRUCTURE,
  });
  return sectionData(query, errorTitle);
}

/**
 * The courts that useCourtTree's walk on the subject's chain has read so far: whole levels, in the tree's order, so a
 * court here comes with every court above it. Empty before the walk's first level, and once a failed or cancelled
 * walk ends unless a newer walk has written since; never the last level, which comes with the whole tree.
 */
export function useCourtTreeLevels(subject: ReadSubject): readonly TreeCourt[] {
  const query = useQuery<readonly TreeCourt[]>({
    queryKey: queryKey("court-tree-levels", subject.chainId, undefined),
    queryFn: skipToken,
  });
  return query.data ?? [];
}

/**
 * A court's policy as the screens use it:
 * - `none`: the court has no policy address; it is named "Court #<id>" and has no text.
 * - `invalid`: the file downloaded but is broken (not a JSON object, or a name that is not text), confirmed by core's
 *   second download: "Invalid Court Data", no text.
 * - `loaded`: the file's fields that are text; a missing or blank name leaves the court named "Court #<id>".
 * A policy that could not be downloaded is not one of these: its read fails (PolicyUnavailable).
 */
export type CourtPolicy =
  | { readonly kind: "none" }
  | { readonly kind: "invalid" }
  | {
      readonly kind: "loaded";
      readonly name?: string;
      readonly description?: string;
      readonly summary?: string;
      readonly requiredSkills?: string;
    };

/**
 * A policy that could not be downloaded, after the page's one automatic retry; at once, with no retry, for a config
 * core refuses (loadPolicy rejects). Its text names no address.
 */
class PolicyUnavailable extends Error {
  constructor() {
    super("The court policy could not be downloaded.");
    this.name = "PolicyUnavailable";
  }
}

const NO_POLICY: CourtPolicy = { kind: "none" };

/** A text field of a downloaded policy, when it is text. */
function textField(policy: Record<string, unknown>, field: string): string | undefined {
  const value = policy[field];
  return typeof value === "string" ? value : undefined;
}

/** What a downloaded policy is to the screens (CourtPolicy). Core's own verdict decides `invalid`. */
function courtPolicy({ policy, problems }: PolicyLoad): CourtPolicy {
  if (
    problems.some(
      ({ field, problem }) => problem === "not an object" || (field === "name" && problem === "not a string"),
    )
  )
    return { kind: "invalid" };
  const fields = policy as Record<string, unknown>;
  const name = textField(fields, "name");
  return {
    kind: "loaded",
    ...(name === undefined || name.trim() === "" ? {} : { name }),
    ...Object.fromEntries(
      (["description", "summary", "requiredSkills"] as const).flatMap((field) => {
        const value = textField(fields, field);
        return value === undefined ? [] : [[field, value]];
      }),
    ),
  };
}

/**
 * One policy file: core's loadPolicy, and when it ends with a download failure, once more with the browser's cache
 * bypassed (cache `reload`), so a cut or stale copy is not shown again. A second failure, or a config core refuses, fails
 * the read with PolicyUnavailable; TanStack itself never retries (the QueryClient's `retry: false`).
 */
async function readCourtPolicy(uri: string, signal: AbortSignal): Promise<CourtPolicy> {
  const load = async (options?: { readonly cache: "reload" }) => {
    try {
      return await unlessCancelled(signal, loadPolicy(courtConfig, uri, options));
    } catch (error) {
      if (signal.aborted) throw error;
      throw new PolicyUnavailable();
    }
  };
  const first = await load();
  const answer = first.error === undefined ? first : await load({ cache: "reload" });
  if (answer.error !== undefined) throw new PolicyUnavailable();
  return courtPolicy(answer);
}

/** The query of the policy at `uri` on the subject's chain: one per chain and address, shared by every court using it. */
function policyQuery(subject: ReadSubject, uri: string) {
  return {
    queryKey: queryKey("policy", subject.chainId, undefined, uri),
    queryFn: ({ signal }: { readonly signal: AbortSignal }) => readCourtPolicy(uri, signal),
    ...STATIC,
  };
}

/** The section view of a policy address that is no file: "" means the court has none. */
const noPolicy = (errorTitle: string): SectionData<CourtPolicy> => ({
  isPending: false,
  isError: false,
  data: NO_POLICY,
  onRetry: () => undefined,
  errorTitle,
});

/**
 * When a view of a failed policy mounts, it downloads the policy again only if it failed before `openedAt`, the time
 * the page showing it opened: a page that started the download itself has then spent its one automatic retry, and
 * Retry downloads it again. Infinity reads every failed policy again on mount.
 */
function retryFailedBefore(openedAt: number) {
  return {
    retryOnMount: ({ state }: { readonly state: { readonly errorUpdatedAt: number } }) =>
      state.errorUpdatedAt < openedAt,
  };
}

/**
 * The policy at `uri` (from useCourtPolicyUri or the tree): "" is `none` with no download; undefined (the address not
 * read yet) waits. Kept for the document; Retry downloads it again for every court and view that shows it. A failed
 * one is downloaded again on mount only if it failed before `openedAt` (retryFailedBefore).
 */
export function usePolicy(
  subject: ReadSubject,
  uri: string | undefined,
  errorTitle: string,
  openedAt = Infinity,
): SectionData<CourtPolicy> {
  const query = useQuery({
    ...policyQuery(subject, uri ?? ""),
    ...retryFailedBefore(openedAt),
    enabled: uri !== undefined && uri !== "",
  });
  return uri === "" ? noPolicy(errorTitle) : sectionData(query, errorTitle);
}

/**
 * The policies at `uris` (each address once), with `settled` true when every one has loaded or failed. A failed one
 * is downloaded again on mount only if it failed before `openedAt` (retryFailedBefore).
 */
export function usePolicies(
  subject: ReadSubject,
  uris: readonly string[],
  errorTitle: string,
  openedAt = Infinity,
): { readonly byUri: ReadonlyMap<string, SectionData<CourtPolicy>>; readonly settled: boolean } {
  const files = [...new Set(uris)].filter((uri) => uri !== "");
  const queries = useQueries({
    queries: files.map((uri) => ({ ...policyQuery(subject, uri), ...retryFailedBefore(openedAt) })),
  });
  const byUri = new Map<string, SectionData<CourtPolicy>>(
    files.map((uri, index) => [uri, sectionData(queries[index] as (typeof queries)[number], errorTitle)]),
  );
  if (uris.includes("")) byUri.set("", noPolicy(errorTitle));
  return { byUri, settled: queries.every((query) => !query.isPending) };
}

/**
 * The name a court is shown by: the policy's name; "Invalid Court Data" for a broken file; "Court #<id>" for no
 * policy, no name, or a policy that could not be downloaded; undefined while it loads.
 */
export function courtName(courtId: bigint, policy: SectionData<CourtPolicy>): string | undefined {
  const { data } = policy;
  if (data?.kind === "loaded" && data.name !== undefined) return data.name;
  if (data?.kind === "invalid") return "Invalid Court Data";
  if (data === undefined && !policy.isError) return undefined;
  return `Court #${courtId.toString()}`;
}
