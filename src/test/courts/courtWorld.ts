import { parseEther } from "viem";
import { afterEach, beforeEach, vi } from "vitest";
import type { CourtParams, GnosisTokens, JurorCourts, PolicyLoad } from "../../core/index.ts";
import { createQueryClient, type QueryClient } from "../../data/index.ts";
import { queryKey } from "../../data/queryKeys.ts";
import { renderRouting, settle } from "../routing/renderRouting.tsx";
import { framedRoutes } from "../shell/framedRoutes.tsx";
import { stubOfflineFetch } from "../wallet/appKitEnvironment.ts";
import { createConnectedTestWallet, createTestWallet, TEST_ACCOUNT } from "../wallet/testWallet.ts";
import { core, mocks, reports, type CourtReadMocks } from "./coreMocks.ts";

// Court data per chain for the Courts pages' tests, answered by stand-ins of core's reads, which the
// test file's vi.mock of the core barrel puts in place (installCourtWorld). Every read the world has no answer for
// fails with SENTINEL, which a test proves never reaches the page.

export const SENTINEL = "SENTINEL-read-error-text";

/** The pages' line under a Stake press whose token balances read failed. */
export const TOKENS_FAILED = "Your token balances could not load.";

/** An 18-decimal amount from its decimal text. */
export const amount = (text: string) => parseEther(text);

/** A policy address of the world: the tag names it (no real content id). */
export const policyUri = (tag: string) => `/ipfs/Qm${tag.padEnd(44, "x")}/policy.json`;

interface WorldCourt {
  readonly children: readonly bigint[];
  readonly uri: string;
  readonly params: CourtParams;
}

interface WorldChain {
  readonly courts: Map<bigint, WorldCourt>;
  /** The Courts page's juror read (its court list as the read gives it), by lowercased account. */
  readonly jurors: Map<string, JurorCourts>;
  /** ExtraViews' stake (queued requests included) by `<lowercased account> <court id>`. */
  readonly stakes: Map<string, bigint>;
  /** KlerosLiquid's applied stake by the same key, where it is not the one in `stakes`. */
  readonly applied: Map<string, bigint>;
  /** KlerosLiquid.phase(): 0 staking, 1 generating, 2 drawing. */
  phase: number;
  readonly pnk: Map<string, bigint>;
  readonly native: Map<string, bigint>;
  /** The Stake press's token read on Gnosis, by lowercased account. */
  readonly tokens?: Map<string, GnosisTokens["balances"]>;
}

interface CourtWorld {
  readonly chains: Record<number, WorldChain>;
  /** loadPolicy's answer by address. */
  readonly policies: Map<string, PolicyLoad>;
}

/** A court's parameters: test values, each replaceable. */
export function params(overrides: Partial<CourtParams> = {}): CourtParams {
  return {
    parent: 0n,
    hiddenVotes: false,
    minStake: amount("3000"),
    alpha: 5000n,
    feeForJuror: amount("0.026"),
    jurorsForCourtJump: 511n,
    ...overrides,
  };
}

export const loaded = (policy: Record<string, unknown>): PolicyLoad => ({ policy, problems: [] });

/** A Gnosis token read with these balances; the figures the Stake press does not use are 0 unless given. */
export function gnosisTokens(
  account: string,
  balances: GnosisTokens["balances"],
  more: Partial<GnosisTokens> = {},
): GnosisTokens {
  return {
    chainId: 100,
    account: account as `0x${string}`,
    blockNumber: 1n,
    balances,
    allowance: 0n,
    stakedTokens: 0n,
    lockedTokens: 0n,
    lockInsolventTransfers: true,
    convertAvailable: 0n,
    ...more,
  };
}

const fail = () => Promise.reject(new Error(SENTINEL));

function answer<T>(value: T | undefined): Promise<T> {
  return value === undefined ? fail() : Promise.resolve(value);
}

/** Answers every mock from `world()`, read at each call, so a test may change the world between reads. */
export function installCourtWorld(mocks: CourtReadMocks, world: () => CourtWorld): void {
  const chain = (chainId: number) => world().chains[chainId];
  mocks.readJurorCourts.mockImplementation((_config, chainId, account) =>
    answer(chain(chainId)?.jurors.get(account.toLowerCase())),
  );
  mocks.readCourtCardStake.mockImplementation((_config, chainId, account, courtId) => {
    const at = chain(chainId);
    const key = `${account.toLowerCase()} ${courtId.toString()}`;
    const view = at?.stakes.get(key);
    return answer(
      at === undefined || view === undefined
        ? undefined
        : { view, applied: at.applied.get(key) ?? view, phase: at.phase },
    );
  });
  mocks.readCourtParams.mockImplementation((_config, chainId, courtId) =>
    answer(chain(chainId)?.courts.get(courtId)?.params),
  );
  mocks.readSubcourt.mockImplementation((_config, chainId, courtId) => {
    const court = chain(chainId)?.courts.get(courtId);
    return answer(court && { children: court.children, timesPerPeriod: [0n, 0n, 0n, 0n] });
  });
  mocks.readPolicyUri.mockImplementation((_config, chainId, courtId) =>
    answer(chain(chainId)?.courts.get(courtId)?.uri),
  );
  mocks.loadPolicy.mockImplementation((_config, uri) => answer(world().policies.get(uri)));
  mocks.readPnkBalance.mockImplementation((_config, chainId, account) =>
    answer(chain(chainId)?.pnk.get(account.toLowerCase())),
  );
  mocks.getBalance.mockImplementation((chainId, account) => answer(chain(chainId)?.native.get(account.toLowerCase())));
  mocks.readTokens.mockImplementation((_config, chainId, account) => {
    const balances = chain(chainId as number)?.tokens?.get(String(account).toLowerCase());
    return Promise.resolve(
      chainId === 100 && balances !== undefined
        ? { ok: true, read: gnosisTokens(String(account), balances) }
        : { ok: false, error: "read-failed", cause: new Error(SENTINEL) },
    );
  });
  // The stake window's own read is each test's: none by default.
  mocks.readStaking.mockResolvedValue({ ok: false, error: "read-failed", cause: new Error(SENTINEL) });
}

const ME = TEST_ACCOUNT.toLowerCase();

/** Long enough that Required Skills, description and summary pass 1,000 characters together. */
const LONG_SUMMARY = `**Policies:**\n\n${"- Jurors read the whole case before voting.\n".repeat(30)}`;

/**
 * The world most tests use. Mainnet: General Court (0) > Blockchain (1) > Token Listing (3), and Corte General en
 * Español (2, hidden votes) under the General Court; the juror (TEST_ACCOUNT) stakes in 3 then 2. Gnosis: other names
 * for the same numbers, and the juror stakes in 1 then 0.
 */
function standardWorld(): CourtWorld {
  const mainnet: WorldChain = {
    courts: new Map([
      [0n, { children: [1n, 2n], uri: policyUri("m0"), params: params({ minStake: amount("3000.9") }) }],
      [1n, { children: [3n], uri: policyUri("m1"), params: params({ parent: 0n }) }],
      [2n, { children: [], uri: policyUri("m2"), params: params({ hiddenVotes: true }) }],
      [
        3n,
        {
          children: [],
          uri: policyUri("m3"),
          params: params({ parent: 1n, minStake: amount("36000"), alpha: 5001n, feeForJuror: amount("0.0049") }),
        },
      ],
    ]),
    jurors: new Map([
      [
        ME,
        {
          courtIds: [3n, 2n],
          stakedTokens: amount("205356.123456789123456789"),
          appliedStakedTokens: amount("205356.123456789123456789"),
          lockedTokens: amount("4000.7"),
        },
      ],
    ]),
    stakes: new Map([
      [`${ME} 3`, amount("66719.9")],
      [`${ME} 2`, amount("71000")],
    ]),
    applied: new Map(),
    phase: 0,
    pnk: new Map([[ME, amount("287936.99")]]),
    native: new Map([[ME, amount("1.23455")]]),
  };
  const gnosis: WorldChain = {
    courts: new Map([
      [0n, { children: [1n], uri: policyUri("g0"), params: params({ feeForJuror: amount("0.005") }) }],
      [1n, { children: [], uri: policyUri("g1"), params: params({ feeForJuror: amount("0.0049") }) }],
    ]),
    jurors: new Map([
      [ME, { courtIds: [1n, 0n], stakedTokens: amount("1500"), appliedStakedTokens: amount("1500"), lockedTokens: 0n }],
    ]),
    stakes: new Map([
      [`${ME} 1`, amount("1000")],
      [`${ME} 0`, amount("500")],
    ]),
    applied: new Map(),
    phase: 0,
    pnk: new Map([[ME, amount("1000")]]),
    native: new Map([[ME, amount("1.23455")]]),
    tokens: new Map([[ME, { xPNK: 0n, stPNK: amount("1000") }]]),
  };
  return {
    chains: { 1: mainnet, 100: gnosis, 10200: gnosis, 11155111: mainnet },
    policies: new Map([
      [policyUri("m0"), loaded({ name: "General Court", description: "Every case starts here.", summary: "Be fair." })],
      [
        policyUri("m1"),
        loaded({
          name: "Blockchain",
          description: "Blockchain cases.",
          summary: LONG_SUMMARY,
          requiredSkills: "Knowing **smart contracts**.",
        }),
      ],
      [policyUri("m2"), loaded({ name: "Corte General en Español" })],
      [
        policyUri("m3"),
        loaded({
          name: "Token Listing",
          description: "Listing tokens. See [the guide](https://guide.invalid/listing) and [Courts](/1/courts).",
          summary: "Token rules.",
        }),
      ],
      [policyUri("g0"), loaded({ name: "Gnosis General", description: "Gnosis cases start here." })],
      [policyUri("g1"), loaded({ name: "Gnosis Curation", description: "Curation on Gnosis." })],
    ]),
  };
}

/** The chain's courts from the general court down, level by level, each once: the order the court tree lists them. */
function levelOrder(chain: WorldChain): { id: bigint; court: WorldCourt }[] {
  const order: { id: bigint; court: WorldCourt }[] = [];
  const seen = new Set([0n]);
  for (let level = [0n]; level.length > 0;) {
    const next: bigint[] = [];
    for (const id of level) {
      const court = chain.courts.get(id);
      if (court === undefined) continue;
      order.push({ id, court });
      for (const child of court.children) {
        if (seen.has(child)) continue;
        seen.add(child);
        next.push(child);
      }
    }
    level = next;
  }
  return order;
}

/**
 * A QueryClient that already holds every chain's court tree, every court's parameters and every policy of the world, so
 * Join a Court draws its Stake place on its first render (the Connect suite looks for it right after the render).
 */
export function warmedJoinClient(world: CourtWorld): QueryClient {
  const client = createQueryClient();
  for (const [chainKey, chain] of Object.entries(world.chains)) {
    const chainId = Number(chainKey);
    const courts = levelOrder(chain);
    for (const { id, court } of courts) {
      client.setQueryData(queryKey("court-params", chainId, undefined, id), court.params);
      const policy = world.policies.get(court.uri)?.policy as Record<string, string> | undefined;
      if (policy !== undefined)
        client.setQueryData(queryKey("policy", chainId, undefined, court.uri), { kind: "loaded", ...policy });
    }
    client.setQueryData(queryKey("court-tree", chainId, undefined), {
      courts: courts.map(({ id, court }) => ({ id, children: court.children, policyUri: court.uri })),
    });
  }
  return client;
}

/** The framed app at `path` with no wallet. */
export function openWithoutWallet(path: string) {
  return renderRouting(framedRoutes(), { config: createTestWallet().config, entries: [path] });
}

/** The framed app at `path` with the test wallet connected on `chainId`, settled. */
export async function openConnected(path: string, chainId = 1) {
  const wallet = await createConnectedTestWallet({ chainId });
  const view = renderRouting(framedRoutes(), { config: wallet.config, entries: [path] });
  await settle();
  return { view };
}

/**
 * The Courts pages' tests' world, new for each test: before each, no network and a standardWorld answering coreMocks'
 * reads; after each, globals, spies and timers reset, and every core and Sentry mock. Returns the current test's world,
 * which a test may change between reads.
 */
export function courtWorldPerTest(): () => CourtWorld {
  let world: CourtWorld;
  beforeEach(() => {
    stubOfflineFetch();
    world = standardWorld();
    installCourtWorld(mocks, () => world);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
    for (const mock of [...Object.values(core), ...Object.values(reports)]) mock.mockReset();
  });
  return () => world;
}
