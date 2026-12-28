import {
  courtName,
  showsFailure,
  useCourtPolicyUri,
  useCourtPolicyUris,
  usePolicies,
  usePolicy,
  type CourtPolicy,
  type ReadSubject,
  type SectionData,
} from "../data/index.ts";

export const POLICY_ERROR = "The court policy could not load.";

/** A court's name where it has none to show: "Court #<id>". */
export const numberedCourt = (courtId: bigint) => `Court #${courtId.toString()}`;

/**
 * A court's name as the pages show it: its policy's name, "Invalid Court Data", or "Court #<id>" when it has no
 * policy or a read of it failed (`failed`: that read, for its Retry); undefined while it loads.
 */
export interface CourtLabel {
  readonly name: string | undefined;
  readonly failed?: SectionData<unknown>;
  /** The read of its policy's address: the one read of a name that repeats. */
  readonly address: SectionData<unknown>;
}

function courtLabel(
  courtId: bigint,
  uri: SectionData<string>,
  policy: SectionData<CourtPolicy> | undefined,
): CourtLabel {
  const failed = [uri, policy].find((read) => read !== undefined && showsFailure(read));
  if (failed !== undefined) return { name: numberedCourt(courtId), failed, address: uri };
  return { name: policy === undefined ? undefined : courtName(courtId, policy), address: uri };
}

export function useCourtLabel(subject: ReadSubject, courtId: bigint): CourtLabel {
  const uri = useCourtPolicyUri(subject, courtId, POLICY_ERROR);
  return courtLabel(courtId, uri, usePolicy(subject, uri.data, POLICY_ERROR));
}

/** useCourtLabel of each court, in their order. */
export function useCourtLabels(subject: ReadSubject, courtIds: readonly bigint[]): readonly CourtLabel[] {
  const uris = useCourtPolicyUris(subject, courtIds, POLICY_ERROR);
  const { byUri } = usePolicies(
    subject,
    uris.flatMap((uri) => uri.data ?? []),
    POLICY_ERROR,
  );
  return uris.map((uri, index) =>
    courtLabel(courtIds[index] as bigint, uri, uri.data === undefined ? undefined : byUri.get(uri.data)),
  );
}
