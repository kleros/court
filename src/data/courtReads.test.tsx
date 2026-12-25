import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CourtCardStake, CourtParams, JurorCourts, PolicyLoad, Subcourt } from "../core/index.ts";
import { courtConfig } from "../env.ts";
import { deferred } from "../test/deferred.ts";
import { answer, stubGateway } from "../test/gateway-double.ts";
import { stubOfflineFetch } from "../test/wallet/appKitEnvironment.ts";
import type { ReadSubject } from "./courtReads.ts";
import { createQueryClient, type QueryClient } from "./queryClient.tsx";
import { queryKey } from "./queryKeys.ts";

const core = vi.hoisted(() => ({
  readJurorCourts: vi.fn<(config: unknown, chainId: number, account: string) => Promise<JurorCourts>>(),
  readCourtCardStake:
    vi.fn<(config: unknown, chainId: number, account: string, courtId: bigint) => Promise<CourtCardStake>>(),
  readCourtParams: vi.fn<(config: unknown, chainId: number, courtId: bigint) => Promise<CourtParams>>(),
  readSubcourt: vi.fn<(config: unknown, chainId: number, courtId: bigint) => Promise<Subcourt>>(),
  readPolicyUri: vi.fn<(config: unknown, chainId: number, courtId: bigint) => Promise<string>>(),
  loadPolicy: vi.fn<(config: unknown, uri: string, options?: { readonly cache?: "reload" }) => Promise<PolicyLoad>>(),
  readPnkBalance: vi.fn<(config: unknown, chainId: number, account: string) => Promise<bigint>>(),
  getBalance: vi.fn<(args: { readonly address: string }) => Promise<bigint>>(),
  realLoadPolicy: undefined as unknown as (
    config: unknown,
    uri: string,
    options?: { readonly cache?: "reload" },
  ) => Promise<PolicyLoad>,
}));

vi.mock("../core/index.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../core/index.ts")>();
  core.realLoadPolicy = original.loadPolicy as typeof core.realLoadPolicy;
  return {
    ...original,
    readJurorCourts: core.readJurorCourts,
    readCourtCardStake: core.readCourtCardStake,
    readCourtParams: core.readCourtParams,
    readSubcourt: core.readSubcourt,
    readPolicyUri: core.readPolicyUri,
    loadPolicy: core.loadPolicy,
    readPnkBalance: core.readPnkBalance,
    readClient: () => ({ getBalance: core.getBalance }),
  };
});

const {
  courtName,
  useCourtCardStake,
  useCourtParams,
  useCourtPolicyUri,
  useCourtTree,
  useCourtTreeLevels,
  useJuror,
  usePolicies,
  usePolicy,
} = await import("./courtReads.ts");
const { useNativeBalance, usePnkBalance } = await import("./frameReads.ts");

const A = "0x00000000000000000000000000000000000A11cE";
const B = "0x0000000000000000000000000000000000000B0b";
const ZERO = `0x${"0".repeat(40)}` as const;
const uri = (tag: string) => `/ipfs/Qm${tag.repeat(44 / tag.length)}/policy.json`;
const URI_A = uri("a");
const URI_B = uri("b");
const SENTINEL = "SENTINEL-gateway-error-text";
const PARAMS: CourtParams = {
  parent: 0n,
  hiddenVotes: false,
  minStake: 1n,
  alpha: 2n,
  feeForJuror: 3n,
  jurorsForCourtJump: 4n,
};
const JUROR: JurorCourts = { courtIds: [2n], stakedTokens: 5n, appliedStakedTokens: 5n, lockedTokens: 1n };
/** No account, on Mainnet. */
const NOBODY: ReadSubject = { chainId: 1, account: undefined };
const loaded = (policy: unknown): PolicyLoad => ({ policy, problems: [] });
const failed: PolicyLoad = { policy: { name: "Invalid Court Data" }, problems: [], error: `${SENTINEL} ${URI_A}` };

let client: QueryClient;
const wrapper = ({ children }: { children?: ReactNode }) => (
  <QueryClientProvider client={client}>{children}</QueryClientProvider>
);
const keys = () =>
  client
    .getQueryCache()
    .getAll()
    .map((query) => query.queryKey);

beforeEach(() => {
  client = createQueryClient();
  stubOfflineFetch();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  core.loadPolicy.mockImplementation(core.realLoadPolicy);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  vi.restoreAllMocks();
  client.clear();
});

describe("the Courts pages' reads", () => {
  it("key every read by every input: kind, chain, the lowercased account or none, court id and address", async () => {
    core.readJurorCourts.mockResolvedValue(JUROR);
    core.readCourtCardStake.mockResolvedValue({ view: 7n, applied: 7n, phase: 0 });
    core.readCourtParams.mockResolvedValue(PARAMS);
    core.readPolicyUri.mockResolvedValue(URI_A);
    core.readSubcourt.mockResolvedValue({ children: [], timesPerPeriod: [0n, 0n, 0n, 0n] });
    core.loadPolicy.mockResolvedValue(loaded({ name: "Court" }));
    const subject = { chainId: 100, account: A } as const;
    renderHook(
      () => [
        useJuror(subject, "x"),
        useCourtCardStake(subject, 2n, "x"),
        useCourtParams(subject, 2n, "x"),
        useCourtPolicyUri(subject, 2n, "x"),
        useCourtTree(subject, "x"),
        usePolicy(subject, URI_A, "x"),
      ],
      { wrapper },
    );
    await waitFor(() => expect(client.isFetching()).toBe(0));
    const account = A.toLowerCase();
    expect(keys()).toEqual([
      ["court", "juror", 100, account],
      ["court", "court-stake", 100, account, "2"],
      ["court", "court-params", 100, "none", "2"],
      ["court", "policy-uri", 100, "none", "2"],
      ["court", "court-tree", 100, "none"],
      ["court", "policy", 100, "none", URI_A],
      ["court", "court-tree-levels", 100, "none"],
    ]);
    expect(core.readJurorCourts).toHaveBeenCalledWith(courtConfig, 100, A);
    expect(core.readCourtCardStake).toHaveBeenCalledWith(courtConfig, 100, A, 2n);
    expect(core.loadPolicy.mock.calls[0]?.[0]).toBe(courtConfig);
  });

  for (const [name, account] of [
    ["without an account", undefined],
    ["for the zero address", ZERO],
  ] as const)
    it(`make no personal read ${name}`, async () => {
      const subject = { chainId: 1, account } as const;
      const { result } = renderHook(
        () => [
          useJuror(subject, "x"),
          useCourtCardStake(subject, 2n, "x"),
          // The balances always name an account: the zero address is the one they must not read.
          ...(account === undefined ? [] : [usePnkBalance(1, account, "x"), useNativeBalance(1, account, "x")]),
        ],
        { wrapper },
      );
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
      expect(core.readJurorCourts).not.toHaveBeenCalled();
      expect(core.readCourtCardStake).not.toHaveBeenCalled();
      expect(core.readPnkBalance).not.toHaveBeenCalled();
      expect(core.getBalance).not.toHaveBeenCalled();
      expect(result.current).toHaveLength(account === undefined ? 2 : 4);
      expect(result.current.every((read) => read.isPending && read.data === undefined)).toBe(true);
    });

  it("read the balances of an account that is not the zero address", async () => {
    core.readPnkBalance.mockResolvedValue(7n);
    core.getBalance.mockResolvedValue(8n);
    const { result } = renderHook(() => [usePnkBalance(1, A, "x"), useNativeBalance(1, A, "x")], { wrapper });
    await waitFor(() => expect(result.current.map((read) => read.data)).toEqual([7n, 8n]));
  });

  it("read one policy once for two courts that share its address", async () => {
    core.loadPolicy.mockResolvedValue(loaded({ name: "Shared" }));
    const subject = NOBODY;
    const { result } = renderHook(
      () => [usePolicy(subject, URI_A, "x"), usePolicy(subject, URI_A, "x"), usePolicies(subject, [URI_A, URI_A], "x")],
      { wrapper },
    );
    await waitFor(() => expect(result.current[2]).toMatchObject({ settled: true }));
    expect(core.loadPolicy).toHaveBeenCalledTimes(1);
  });

  it("never retry a failed chain read by themselves", async () => {
    core.readJurorCourts.mockRejectedValue(new Error("SENTINEL-rpc"));
    const { result } = renderHook(() => useJuror({ chainId: 1, account: A }, "Courts not loaded"), { wrapper });
    await waitFor(() => expect(result.current.isError).toBe(true));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(core.readJurorCourts).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(result.current)).not.toContain("SENTINEL");
  });

  it("keep a loaded value when a refetch fails", async () => {
    core.readJurorCourts.mockResolvedValueOnce(JUROR).mockRejectedValue(new Error("SENTINEL-rpc"));
    const { result } = renderHook(() => useJuror({ chainId: 1, account: A }, "x"), { wrapper });
    await waitFor(() => expect(result.current.data).toEqual(JUROR));
    result.current.onRetry();
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.data).toEqual(JUROR);
  });
});

/** What the screens show for a policy: the court's name and, for a failure, the section's fixed title. */
function PolicyView({ courtId, policyUri }: { readonly courtId: bigint; readonly policyUri: string }) {
  const policy = usePolicy(NOBODY, policyUri, "The court policy could not load.");
  return (
    <p>
      {courtName(courtId, policy) ?? "loading"} {policy.isError ? policy.errorTitle : ""}
    </p>
  );
}

describe("a court's policy", () => {
  for (const [name, loads, shown, kind] of [
    ["a downloaded policy with a name", [loaded({ name: "Oracle Court", summary: "s" })], "Oracle Court", "loaded"],
    ["one that fails, then downloads", [failed, loaded({ name: "Oracle Court" })], "Oracle Court", "loaded"],
    ["one that fails twice", [failed, failed], "Court #24 The court policy could not load.", undefined],
    [
      "a broken body (not an object), confirmed",
      [{ policy: "<html>", problems: [{ problem: "not an object" }] }],
      "Invalid Court Data",
      "invalid",
    ],
    [
      "a name that is not text, confirmed",
      [{ policy: { name: 5 }, problems: [{ field: "name", problem: "not a string" }] }],
      "Invalid Court Data",
      "invalid",
    ],
    [
      "one with no name",
      [{ policy: { summary: "s" }, problems: [{ field: "name", problem: "missing" }] }],
      "Court #24",
      "loaded",
    ],
    [
      "one with a blank name",
      [{ policy: { name: "  " }, problems: [{ field: "name", problem: "empty" }] }],
      "Court #24",
      "loaded",
    ],
  ] as const)
    it(`shows ${name} as ${JSON.stringify(shown)}, with no address or download text anywhere`, async () => {
      for (const load of loads) core.loadPolicy.mockResolvedValueOnce(load as PolicyLoad);
      const { container } = render(<PolicyView courtId={24n} policyUri={URI_A} />, { wrapper });
      await waitFor(() => expect(container.textContent?.trim()).toBe(shown));
      expect(core.loadPolicy).toHaveBeenCalledTimes(loads.length);
      const query = client.getQueryCache().getAll()[0];
      expect(query?.state.data === undefined ? undefined : (query.state.data as { kind: string }).kind).toBe(kind);
      for (const text of [JSON.stringify(query?.state), container.innerHTML, String(query?.state.error?.message)]) {
        expect(text).not.toContain(SENTINEL);
        expect(text).not.toContain(URI_A.slice(6, 20));
      }
    });

  it("downloads a failed policy once more with the browser's cache bypassed, the first time with its default", async () => {
    core.loadPolicy.mockResolvedValue(failed);
    render(<PolicyView courtId={24n} policyUri={URI_A} />, { wrapper });
    await waitFor(() => expect(core.loadPolicy).toHaveBeenCalledTimes(2));
    expect(core.loadPolicy.mock.calls.map(([, given, options]) => [given, options])).toEqual([
      [URI_A, undefined],
      [URI_A, { cache: "reload" }],
    ]);
  });

  it("fails with the fixed error, and no second download, when core refuses its config", async () => {
    core.loadPolicy.mockRejectedValue(new Error(`No IPFS gateway configured ${SENTINEL}`));
    const { result } = renderHook(() => usePolicy(NOBODY, URI_A, "x"), { wrapper });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(core.loadPolicy).toHaveBeenCalledTimes(1);
    expect(client.getQueryCache().getAll()[0]?.state.error?.message).toBe("The court policy could not be downloaded.");
  });

  it("is none for a court without an address, with no download", async () => {
    const { result } = renderHook(() => usePolicy(NOBODY, "", "x"), { wrapper });
    expect(result.current.data).toEqual({ kind: "none" });
    expect(courtName(3n, result.current)).toBe("Court #3");
    expect(core.loadPolicy).not.toHaveBeenCalled();
  });

  it("keeps only the text fields that are text", async () => {
    core.loadPolicy.mockResolvedValue({
      policy: { name: "N", description: 5, summary: "S", requiredSkills: null },
      problems: [
        { field: "description", problem: "not a string" },
        { field: "requiredSkills", problem: "not a string" },
      ],
    });
    const { result } = renderHook(() => usePolicy(NOBODY, URI_A, "x"), { wrapper });
    await waitFor(() => expect(result.current.data).toEqual({ kind: "loaded", name: "N", summary: "S" }));
  });

  it("updates every court and view that shows it on one Retry, with no tree read", async () => {
    core.loadPolicy
      .mockResolvedValueOnce(failed)
      .mockResolvedValueOnce(failed)
      .mockResolvedValue(loaded({ name: "Back" }));
    core.readSubcourt.mockResolvedValue({ children: [], timesPerPeriod: [0n, 0n, 0n, 0n] });
    core.readPolicyUri.mockResolvedValue(URI_A);
    const subject = NOBODY;
    const { result } = renderHook(
      () => {
        const tree = useCourtTree(subject, "x");
        return {
          tree,
          card: usePolicy(subject, URI_A, "x"),
          field: usePolicy(subject, URI_A, "x"),
          all: usePolicies(subject, [URI_A], "x"),
        };
      },
      { wrapper },
    );
    await waitFor(() => expect(result.current.card.isError).toBe(true));
    const treeReads = core.readSubcourt.mock.calls.length;
    act(() => {
      result.current.card.onRetry();
    });
    await waitFor(() => expect(courtName(0n, result.current.field)).toBe("Back"));
    expect(courtName(0n, result.current.card)).toBe("Back");
    expect(courtName(0n, result.current.all.byUri.get(URI_A) as never)).toBe("Back");
    expect(core.readSubcourt).toHaveBeenCalledTimes(treeReads);
  });
});

describe("a court's policy through core's loadPolicy and the file server", () => {
  const URL_A = `${courtConfig.ipfsGateway}${URI_A}`;

  async function shownFor(plan: Parameters<typeof stubGateway>[0]) {
    const server = stubGateway(plan);
    const { container } = render(<PolicyView courtId={24n} policyUri={URI_A} />, { wrapper });
    await waitFor(() => expect(container.textContent).not.toContain("loading"), { timeout: 3000 });
    return { text: container.textContent?.trim(), server };
  }

  it("shows the policy when a malformed body is followed by a good one", async () => {
    const { text, server } = await shownFor((url, n) => {
      expect(url).toBe(URL_A);
      return n === 0 ? answer("<html>") : answer(JSON.stringify({ name: "Token Listing" }));
    });
    expect(text).toBe("Token Listing");
    expect(server.requests).toHaveLength(2);
  });

  it("shows Invalid Court Data for the same malformed bytes twice, each delivered in full", async () => {
    const body = "<html>moved</html>";
    expect((await shownFor(() => answer(body, { declared: body.length }))).text).toBe("Invalid Court Data");
  });

  it("shows Invalid Court Data for the same name that is not text twice", async () => {
    expect((await shownFor(() => answer(JSON.stringify({ name: 5 })))).text).toBe("Invalid Court Data");
  });

  it("shows Court #<id> with could not load for identical short deliveries, after the one automatic retry", async () => {
    const { text, server } = await shownFor(() => answer('{"name":"Gen', { declared: 40 }));
    expect(text).toBe("Court #24 The court policy could not load.");
    expect(server.requests.map((request) => request.init?.cache)).toEqual([undefined, "reload", "reload", "reload"]);
  });
});

describe("the court tree", () => {
  const subcourts: Record<string, readonly bigint[]> = { "0": [1n, 2n], "1": [3n, 2n], "2": [4n], "3": [], "4": [] };

  beforeEach(() => {
    core.readSubcourt.mockImplementation((_config, _chain, id) =>
      Promise.resolve({ children: subcourts[id.toString()] ?? [], timesPerPeriod: [0n, 0n, 0n, 0n] }),
    );
    core.readPolicyUri.mockImplementation((_config, _chain, id) => Promise.resolve(id === 3n ? "" : uri(String(id))));
  });

  it("is read breadth first, children in contract order, a court listed twice read once, two chain reads a court", async () => {
    const { result } = renderHook(() => useCourtTree({ chainId: 100, account: A }, "x"), { wrapper });
    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(result.current.data?.courts.map((court) => [court.id, court.children, court.policyUri])).toEqual([
      [0n, [1n, 2n], uri("0")],
      [1n, [3n, 2n], uri("1")],
      [2n, [4n], uri("2")],
      [3n, [], ""],
      [4n, [], uri("4")],
    ]);
    expect(core.readSubcourt.mock.calls.map(([, chain, id]) => [chain, id])).toEqual([
      [100, 0n],
      [100, 1n],
      [100, 2n],
      [100, 3n],
      [100, 4n],
    ]);
    expect(core.readPolicyUri).toHaveBeenCalledTimes(5);
    expect(core.readCourtParams).not.toHaveBeenCalled();
  });

  for (const read of ["readSubcourt", "readPolicyUri"] as const)
    it(`fails whole when one ${read} fails`, async () => {
      core[read].mockImplementation(((_config: unknown, _chain: number, id: bigint) =>
        id === 2n
          ? Promise.reject(new Error("SENTINEL-rpc"))
          : read === "readSubcourt"
            ? Promise.resolve({ children: subcourts[id.toString()] ?? [], timesPerPeriod: [0n, 0n, 0n, 0n] })
            : Promise.resolve(uri(String(id)))) as never);
      const { result } = renderHook(() => useCourtTree(NOBODY, "The courts could not load."), {
        wrapper,
      });
      await waitFor(() => expect(result.current.isError).toBe(true));
      expect(result.current.data).toBeUndefined();
      expect(result.current.errorTitle).toBe("The courts could not load.");
    });

  it("opens with a court whose policy failed, named Court #<id>", async () => {
    core.loadPolicy.mockImplementation((_config, given) =>
      Promise.resolve(given === uri("4") ? failed : loaded({ name: given })),
    );
    const subject = NOBODY;
    const { result } = renderHook(
      () => {
        const tree = useCourtTree(subject, "x");
        return { tree, names: usePolicies(subject, tree.data?.courts.map((court) => court.policyUri) ?? [], "x") };
      },
      { wrapper },
    );
    await waitFor(() => expect(result.current.tree.data !== undefined && result.current.names.settled).toBe(true));
    expect(courtName(4n, result.current.names.byUri.get(uri("4")) as never)).toBe("Court #4");
    expect(courtName(3n, result.current.names.byUri.get("") as never)).toBe("Court #3");
    expect(courtName(0n, result.current.names.byUri.get(uri("0")) as never)).toBe(uri("0"));
  });
});

describe("the court tree's levels read so far", () => {
  const subcourts: Record<string, readonly bigint[]> = { "0": [1n, 2n], "1": [3n], "2": [4n], "3": [], "4": [] };
  const LEVELS = queryKey("court-tree-levels", 1, undefined);
  /** The deepest level's reads (courts 3 and 4), each answered or failed by the test. */
  let deepest: ReturnType<typeof deferred<Subcourt>>[];

  beforeEach(() => {
    deepest = [];
    core.readSubcourt.mockImplementation((_config, _chain, id) => {
      const subcourt = { children: subcourts[id.toString()] ?? [], timesPerPeriod: [0n, 0n, 0n, 0n] } as Subcourt;
      if (id < 3n) return Promise.resolve(subcourt);
      const read = deferred<Subcourt>();
      deepest.push(read);
      return read.promise;
    });
    core.readPolicyUri.mockImplementation((_config, _chain, id) => Promise.resolve(uri(String(id))));
    core.loadPolicy.mockResolvedValue(loaded({ name: "Court" }));
  });

  const ids = (courts: readonly { readonly id: bigint }[] | undefined) => courts?.map((court) => court.id);
  /** Lets every answered read, and the walk waiting on it, run on. */
  const settleReads = () =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

  it("are empty when the walk starts and grow by whole levels, in the tree's order, the last level left to the tree", async () => {
    const { result } = renderHook(() => ({ tree: useCourtTree(NOBODY, "x"), levels: useCourtTreeLevels(NOBODY) }), {
      wrapper,
    });
    expect(result.current.levels).toEqual([]);
    await waitFor(() => expect(deepest).toHaveLength(2));
    expect(ids(result.current.levels)).toEqual([0n, 1n, 2n]);
    expect(result.current.levels.map((court) => court.policyUri)).toEqual([uri("0"), uri("1"), uri("2")]);
    expect(result.current.tree.data).toBeUndefined();
    await act(async () => {
      for (const read of deepest) read.resolve({ children: [], timesPerPeriod: [0n, 0n, 0n, 0n] });
      await Promise.resolve();
    });
    await waitFor(() => expect(result.current.tree.data).toBeDefined());
    expect(ids(result.current.tree.data?.courts)).toEqual([0n, 1n, 2n, 3n, 4n]);
    expect(ids(result.current.levels)).toEqual([0n, 1n, 2n]);
  });

  it("are empty again when the walk fails after its first levels", async () => {
    const { result } = renderHook(() => ({ tree: useCourtTree(NOBODY, "x"), levels: useCourtTreeLevels(NOBODY) }), {
      wrapper,
    });
    await waitFor(() => expect(ids(result.current.levels)).toEqual([0n, 1n, 2n]));
    await act(async () => {
      deepest[0]?.reject(new Error("SENTINEL-rpc"));
      await Promise.resolve();
    });
    await waitFor(() => expect(result.current.tree.isError).toBe(true));
    expect(result.current.levels).toEqual([]);
  });

  it("are empty again when the walk is cancelled because no view shows the tree any more", async () => {
    const { result, unmount } = renderHook(
      () => ({ tree: useCourtTree(NOBODY, "x"), levels: useCourtTreeLevels(NOBODY) }),
      { wrapper },
    );
    await waitFor(() => expect(ids(result.current.levels)).toEqual([0n, 1n, 2n]));
    unmount();
    await act(async () => {
      for (const read of deepest) read.resolve({ children: [], timesPerPeriod: [0n, 0n, 0n, 0n] });
      await Promise.resolve();
    });
    await waitFor(() => expect(client.getQueryData(LEVELS)).toEqual([]));
  });

  it("keep a newer walk's levels when an older walk on the chain ends in failure after it", async () => {
    const older = renderHook(() => useCourtTree(NOBODY, "x"), { wrapper });
    await waitFor(() => expect(deepest).toHaveLength(2));
    // The view leaves (its walk is cancelled) and a new one starts the next walk.
    older.unmount();
    const { result } = renderHook(() => ({ tree: useCourtTree(NOBODY, "x"), levels: useCourtTreeLevels(NOBODY) }), {
      wrapper,
    });
    await waitFor(() => expect(deepest).toHaveLength(4));
    expect(ids(result.current.levels)).toEqual([0n, 1n, 2n]);
    await act(async () => {
      deepest[0]?.reject(new Error("SENTINEL-rpc"));
      deepest[1]?.resolve({ children: [], timesPerPeriod: [0n, 0n, 0n, 0n] });
      await Promise.resolve();
    });
    await settleReads();
    expect(ids(result.current.levels)).toEqual([0n, 1n, 2n]);
    expect(ids(client.getQueryData(LEVELS))).toEqual([0n, 1n, 2n]);
    await act(async () => {
      for (const read of deepest.slice(2)) read.resolve({ children: [], timesPerPeriod: [0n, 0n, 0n, 0n] });
      await Promise.resolve();
    });
    await waitFor(() => expect(result.current.tree.data).toBeDefined());
    expect(ids(result.current.tree.data?.courts)).toEqual([0n, 1n, 2n, 3n, 4n]);
    expect(ids(result.current.levels)).toEqual([0n, 1n, 2n]);
  });
});

describe("a policy download that never answers", () => {
  it("settles its court as Court #<id> after 20 s, its one retry and 20 s more, and holds no other read", async () => {
    vi.useFakeTimers();
    stubGateway((url) => (url.includes(URI_B) ? "never" : answer(JSON.stringify({ name: "Picked" }))));
    core.readCourtParams.mockResolvedValue(PARAMS);
    const subject = NOBODY;
    const { result } = renderHook(
      () => ({
        names: usePolicies(subject, [URI_A, URI_B], "x"),
        picked: usePolicy(subject, URI_A, "x"),
        terms: useCourtParams(subject, 5n, "x"),
      }),
      { wrapper },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(courtName(5n, result.current.picked)).toBe("Picked");
    expect(result.current.terms.data).toEqual(PARAMS);
    expect(result.current.names.settled).toBe(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(result.current.names.settled).toBe(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(result.current.names.settled).toBe(true);
    expect(courtName(9n, result.current.names.byUri.get(URI_B) as never)).toBe("Court #9");
  });
});

describe("how long reads are kept and when they are read again", () => {
  it("keeps a policy past 5 minutes without a view, and reads a failed one again when a view mounts", async () => {
    vi.useFakeTimers();
    core.loadPolicy.mockImplementation((_config, given) =>
      Promise.resolve(given === URI_B ? failed : loaded({ name: "A" })),
    );
    const subject = NOBODY;
    const mount = () => renderHook(() => [usePolicy(subject, URI_A, "x"), usePolicy(subject, URI_B, "x")], { wrapper });
    const first = mount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    first.unmount();
    expect(core.loadPolicy.mock.calls.map(([, given]) => given)).toEqual([URI_A, URI_B, URI_B]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6 * 60_000);
    });
    mount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(core.loadPolicy.mock.calls.map(([, given]) => given)).toEqual([URI_A, URI_B, URI_B, URI_B, URI_B]);
  });

  it("reads a failed live read again at its next 60 s refresh, never sooner", async () => {
    vi.useFakeTimers();
    core.readJurorCourts.mockRejectedValueOnce(new Error("SENTINEL-rpc")).mockResolvedValue(JUROR);
    const { result } = renderHook(() => useJuror({ chainId: 1, account: A }, "x"), { wrapper });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(59_000);
    });
    expect(result.current.isError).toBe(true);
    expect(core.readJurorCourts).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(core.readJurorCourts).toHaveBeenCalledTimes(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(result.current.data).toEqual(JUROR);
  });

  function hidden(value: boolean) {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: value ? "hidden" : "visible" });
    window.dispatchEvent(new Event("visibilitychange"));
  }

  it("reads live kinds again every 60 s while the page is visible, not while hidden; the tree and a policy not at 60 s", async () => {
    vi.useFakeTimers();
    core.readJurorCourts.mockResolvedValue(JUROR);
    core.readCourtParams.mockResolvedValue(PARAMS);
    core.readSubcourt.mockResolvedValue({ children: [], timesPerPeriod: [0n, 0n, 0n, 0n] });
    core.readPolicyUri.mockResolvedValue(URI_A);
    core.loadPolicy.mockResolvedValue(loaded({ name: "A" }));
    const subject = { chainId: 1, account: A } as const;
    renderHook(
      () => [
        useJuror(subject, "x"),
        useCourtParams(subject, 1n, "x"),
        useCourtTree(subject, "x"),
        usePolicy(subject, URI_A, "x"),
      ],
      { wrapper },
    );
    const counts = () =>
      [core.readJurorCourts, core.readCourtParams, core.readSubcourt, core.loadPolicy].map(
        (read) => read.mock.calls.length,
      );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(counts()).toEqual([1, 1, 1, 1]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(59_000);
    });
    expect(counts()).toEqual([1, 1, 1, 1]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(counts()).toEqual([2, 2, 1, 1]);
    try {
      hidden(true);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(180_000);
      });
      expect(counts()).toEqual([2, 2, 1, 1]);
    } finally {
      hidden(false);
    }
  });

  it("reads the court tree again every 10 minutes while the page is visible, not sooner and not while hidden", async () => {
    vi.useFakeTimers();
    core.readSubcourt.mockResolvedValue({ children: [], timesPerPeriod: [0n, 0n, 0n, 0n] });
    // Governance points the court at another policy file between the two walks.
    core.readPolicyUri.mockResolvedValueOnce(URI_A).mockResolvedValue(URI_B);
    core.loadPolicy.mockImplementation((_config, address) =>
      Promise.resolve(loaded({ name: address === URI_A ? "Old policy" : "New policy" })),
    );
    const { result } = renderHook(
      () => {
        const tree = useCourtTree(NOBODY, "x");
        return { tree, policy: usePolicy(NOBODY, tree.data?.courts[0]?.policyUri, "x") };
      },
      { wrapper },
    );
    const walks = () => core.readSubcourt.mock.calls.length;
    const shownName = () =>
      result.current.policy.data?.kind === "loaded" ? result.current.policy.data.name : undefined;
    // The tree, then (drawn again with its address) the policy.
    for (const step of [50, 50])
      await act(async () => {
        await vi.advanceTimersByTimeAsync(step);
      });
    expect(walks()).toBe(1);
    expect(shownName()).toBe("Old policy");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10 * 60_000 - 1_000);
    });
    expect(walks()).toBe(1);
    for (const step of [1_000, 50])
      await act(async () => {
        await vi.advanceTimersByTimeAsync(step);
      });
    expect(walks()).toBe(2);
    expect(result.current.tree.data?.courts[0]?.policyUri).toBe(URI_B);
    expect(shownName()).toBe("New policy");
    try {
      hidden(true);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30 * 60_000);
      });
      expect(walks()).toBe(2);
    } finally {
      hidden(false);
    }
  });
});

describe("the court structure's policy files", () => {
  it("start downloading as each level of the walk is read, before its deeper levels answer", async () => {
    const deeper = deferred<Subcourt>();
    core.readSubcourt.mockImplementation((_config, _chainId, courtId) =>
      courtId === 0n ? Promise.resolve({ children: [1n], timesPerPeriod: [0n, 0n, 0n, 0n] }) : deeper.promise,
    );
    core.readPolicyUri.mockImplementation((_config, _chainId, courtId) =>
      Promise.resolve(courtId === 0n ? URI_A : URI_B),
    );
    core.loadPolicy.mockResolvedValue(loaded({ name: "General Court" }));
    const { result } = renderHook(() => useCourtTree(NOBODY, "x"), { wrapper });
    await waitFor(() => expect(core.loadPolicy.mock.calls.map(([, address]) => address)).toEqual([URI_A]));
    expect(result.current.isPending).toBe(true);
    await act(async () => {
      deeper.resolve({ children: [], timesPerPeriod: [0n, 0n, 0n, 0n] });
      await Promise.resolve();
    });
    await waitFor(() => expect(result.current.data?.courts).toHaveLength(2));
    await waitFor(() => expect(core.loadPolicy.mock.calls.map(([, address]) => address)).toEqual([URI_A, URI_B]));
  });
});

describe("late answers", () => {
  /** A juror read per account and chain that the test answers. */
  function heldJurorReads() {
    const held = new Map<string, ReturnType<typeof deferred<JurorCourts>>[]>();
    core.readJurorCourts.mockImplementation((_config, chainId, account) => {
      const key = `${String(chainId)} ${account}`;
      const read = deferred<JurorCourts>();
      held.set(key, [...(held.get(key) ?? []), read]);
      return read.promise;
    });
    return (key: string, index: number, juror: JurorCourts) =>
      act(async () => {
        held.get(key)?.[index]?.resolve(juror);
        await Promise.resolve();
      });
  }
  const juror = (staked: bigint): JurorCourts => ({
    courtIds: [],
    stakedTokens: staked,
    appliedStakedTokens: staked,
    lockedTokens: 0n,
  });

  for (const [name, next] of [
    ["another account", { chainId: 1, account: B }],
    ["another chain", { chainId: 100, account: A }],
    ["no account (Disconnect)", { chainId: 1, account: undefined }],
  ] as const)
    it(`never show account A's answer after a move to ${name}`, async () => {
      const answer = heldJurorReads();
      const { result, rerender } = renderHook(({ subject }) => useJuror(subject, "x"), {
        wrapper,
        initialProps: { subject: { chainId: 1, account: A } as ReadSubject },
      });
      rerender({ subject: next });
      await answer(`1 ${A}`, 0, juror(1n));
      expect(result.current.data).toBeUndefined();
    });

  it("show only the new read's answer after A, then B, then A again", async () => {
    const answer = heldJurorReads();
    const { result, rerender } = renderHook(({ account }) => useJuror({ chainId: 1, account }, "x"), {
      wrapper,
      initialProps: { account: A as `0x${string}` },
    });
    rerender({ account: B });
    rerender({ account: A });
    await waitFor(() => expect(core.readJurorCourts).toHaveBeenCalledTimes(3));
    await answer(`1 ${A}`, 0, juror(1n));
    expect(result.current.data).toBeUndefined();
    await answer(`1 ${A}`, 1, juror(2n));
    await waitFor(() => expect(result.current.data?.stakedTokens).toBe(2n));
  });

  it("never let an old chain's policy answer replace the new chain's", async () => {
    const old = deferred<PolicyLoad>();
    core.loadPolicy.mockImplementation((_config, given) =>
      given === URI_A ? old.promise : Promise.resolve(loaded({ name: "New" })),
    );
    const { result, rerender } = renderHook(
      ({ chainId, policyUri }) => usePolicy({ chainId, account: undefined }, policyUri, "x"),
      {
        wrapper,
        initialProps: { chainId: 1 as 1 | 100, policyUri: URI_A },
      },
    );
    rerender({ chainId: 100, policyUri: URI_B });
    await waitFor(() => expect(courtName(0n, result.current)).toBe("New"));
    await act(async () => {
      old.resolve(loaded({ name: "Old" }));
      await Promise.resolve();
    });
    expect(courtName(0n, result.current)).toBe("New");
  });
});
