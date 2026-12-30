import { chainName } from "../../core/index.ts";
import { useCaseElsewhere } from "../../data/index.ts";
import { paths, useSubject } from "../../routing/index.ts";
import { PageHead, PageLink } from "../../ui/index.ts";
import { RouterLink } from "../../widgets/index.ts";

/** A case number the page's chain has no case of, and whether the other main chain has one. */
export function MissingCase({ chainLabel, caseId }: { readonly chainLabel: string; readonly caseId: bigint }) {
  const other = useCaseElsewhere(useSubject(), caseId);
  const id = caseId.toString();
  let elsewhere = "";
  if (other?.exists === false) elsewhere = ` or on ${chainName(other.chainId)}`;
  return (
    <PageHead
      title="Case not found"
      chain={chainLabel}
      below={
        <div className="flex flex-col items-start gap-2 text-base">
          <p>
            Case {id} does not exist on {chainLabel}
            {elsewhere}.
          </p>
          {other?.exists === true && (
            <>
              <p>
                Case {id} on {chainName(other.chainId)} is a different case.
              </p>
              <PageLink
                to={paths.case(other.chainId, caseId)}
                linkAs={RouterLink}
                variant="card"
                className="mt-1 text-base"
              >
                {`Go to case ${id} on ${chainName(other.chainId)}`}
              </PageLink>
            </>
          )}
        </div>
      }
    />
  );
}
