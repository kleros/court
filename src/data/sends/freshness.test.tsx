import { QueryClient, QueryClientProvider, QueryObserver } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { heldAnswer } from "../../test/wallet/coreWalletDouble.ts";
import { queryKey, type QueryKind } from "../queryKeys.ts";
import { cancelOlderReads, readKindsAgain, useFloor } from "./freshness.ts";

const JUROR = "0x00000000000000000000000000000000000000a1";
const OTHER = "0x00000000000000000000000000000000000000a2";
const SUBJECT = { chainId: 100, account: JUROR };
const KINDS: readonly QueryKind[] = ["tokens", "court-stake"];

/** Every answer given so far has landed, or been dropped. */
const landed = () => new Promise((done) => setTimeout(done));

/** A query on screen, of one court when `courts` names it: each of its reads is answered by hand. */
function shown(
  client: QueryClient,
  kind: QueryKind,
  chainId: number = SUBJECT.chainId,
  account: string = JUROR,
  ...courts: readonly number[]
) {
  const key = queryKey(kind, chainId, account, ...courts);
  const reads: ReturnType<typeof heldAnswer>[] = [];
  const observer = new QueryObserver(client, {
    queryKey: key,
    queryFn: () => {
      const read = heldAnswer();
      reads.push(read);
      return read.promise;
    },
  });
  observer.subscribe(() => undefined);
  return { key, reads, data: () => client.getQueryData(key) };
}

describe("the reads after a send's result", () => {
  it("lets no answer of a read begun before the result land, and reads the given kinds again", async () => {
    const client = new QueryClient();
    const tokens = shown(client, "tokens");
    const stake = shown(client, "court-stake", SUBJECT.chainId, JUROR, 7);

    await cancelOlderReads(client, SUBJECT, KINDS, { receiptBlock: 8n });
    client.setQueryData(tokens.key, "the result's state");
    tokens.reads[0]?.resolve("before the result");
    stake.reads[0]?.resolve("before the result");
    await landed();
    expect([tokens.data(), stake.data()]).toEqual(["the result's state", undefined]);

    // A sender that put its result's state in reads only the rest.
    readKindsAgain(client, SUBJECT, ["court-stake"]);
    expect([tokens.reads.length, stake.reads.length]).toEqual([1, 2]);
  });

  it("leaves the reads of other kinds, accounts and chains", async () => {
    const client = new QueryClient();
    const others = [
      shown(client, "juror"),
      shown(client, "tokens", SUBJECT.chainId, OTHER),
      shown(client, "tokens", 1),
    ];

    await cancelOlderReads(client, SUBJECT, KINDS, {});
    for (const { reads } of others) reads[0]?.resolve("read");
    await landed();
    readKindsAgain(client, SUBJECT, KINDS);
    expect(others.map(({ reads, data }) => [reads.length, data()])).toEqual(others.map(() => [1, "read"]));
  });

  it("raises the floor of the result's account and chain to the result's blocks", async () => {
    const client = new QueryClient();
    const wrapper = ({ children }: { readonly children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    await cancelOlderReads(client, SUBJECT, KINDS, { receiptBlock: 8n, stateBlock: 9n });
    const floors = renderHook(() => [useFloor(100, JUROR), useFloor(100, OTHER), useFloor(1, JUROR)], { wrapper });
    expect(floors.result.current).toEqual([{ block: 9n }, undefined, undefined]);
  });
});
