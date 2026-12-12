import {
  courtName,
  showsFailure,
  useCourtPolicyUri,
  usePolicy,
  type ReadSubject,
  type SectionData,
} from "../../data/index.ts";

export const POLICY_ERROR = "The court policy could not load.";

/** A court's name where it has none to show: "Court #<id>". */
export const numberedCourt = (courtId: bigint) => `Court #${courtId.toString()}`;

/**
 * A court's name as the Courts pages show it: its policy's name, "Invalid Court Data", or "Court #<id>" when it has no
 * policy or a read of it failed (`failed`: that read, for its Retry); undefined while it loads.
 */
export function useCourtLabel(
  subject: ReadSubject,
  courtId: bigint,
): { readonly name: string | undefined; readonly failed?: SectionData<unknown> } {
  const uri = useCourtPolicyUri(subject, courtId, POLICY_ERROR);
  const policy = usePolicy(subject, uri.data, POLICY_ERROR);
  const failed = [uri, policy].find(showsFailure);
  return failed === undefined ? { name: courtName(courtId, policy) } : { name: numberedCourt(courtId), failed };
}
