// @vitest-environment node
import { formatEther } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { APY_MAX_PERCENT, readApy, type ApyFetch, type ApyOptions } from "./apy.ts";
import type { CourtConfig } from "./config.ts";
import { addresses, calldata, fixtureConfig, words } from "./testing/rpc-fixture.ts";

// Every input is made up. The clock is always injected (local time), so the real clock never picks a month.

const E18 = 10n ** 18n;
const amount = (wei: bigint) => ({ type: "BigNumber", hex: `0x${wei.toString(16)}` });

const MANIFEST = {
  "1": ["QmEthA/snapshot-2026-08.json", "QmEthB/snapshot-2026-09.json", "QmEthC/snapshot-2026-10.json"],
  "100": [
    "QmGnoA/xdai-snapshot-2026-08.json",
    "QmGnoB/xdai-snapshot-2026-09.json",
    "QmGnoC/xdai-snapshot-2026-10.json",
  ],
};

interface FileModel {
  readonly claimable: bigint;
  readonly staked: bigint;
  readonly supply?: bigint;
}

const FILES: Record<string, FileModel> = {
  "QmEthA/snapshot-2026-08.json": {
    claimable: 3_300_000n * E18,
    staked: 270_000_000n * E18,
    supply: 760_000_000n * E18,
  },
  "QmEthB/snapshot-2026-09.json": {
    claimable: 3_100_000n * E18,
    staked: 280_000_000n * E18,
    supply: 750_000_000n * E18,
  },
  "QmEthC/snapshot-2026-10.json": {
    claimable: 2_900_000n * E18,
    staked: 290_000_000n * E18,
    supply: 740_000_000n * E18,
  },
  "QmGnoA/xdai-snapshot-2026-08.json": { claimable: 370_000n * E18, staked: 42_000_000n * E18, supply: 1n * E18 },
  "QmGnoB/xdai-snapshot-2026-09.json": { claimable: 345_000n * E18, staked: 43_000_000n * E18, supply: 1n * E18 },
  "QmGnoC/xdai-snapshot-2026-10.json": { claimable: 320_000n * E18, staked: 44_000_000n * E18, supply: 1n * E18 },
};

const fileJson = ({ claimable, staked, supply }: FileModel) => ({
  totalClaimable: amount(claimable),
  averageTotalStaked: amount(staked),
  ...(supply === undefined ? {} : { adjustedSupply: amount(supply) }),
  merkleTree: { root: `0x${"11".repeat(32)}`, claims: {} },
});

const GATEWAY = "https://ipfs.invalid";
const BOARD = { 1: "https://board.invalid/1", 100: "https://board.invalid/100" } as const;
const OCTOBER_2026 = new Date(2026, 9, 15, 12).getTime();

type Answer = unknown | "fail" | "hang";

interface Plan {
  /** klerosboard answers per chain (the JSON body), "fail" (non-2xx) or "hang"; default tokenStaked per BOARD_STAKED. */
  readonly board?: Partial<Record<1 | 100, Answer>>;
  /** File JSON per entry, "fail" or "hang"; default FILES. */
  readonly files?: Readonly<Record<string, Answer>>;
}

const BOARD_STAKED = { 1: 300_000_000n * E18, 100: 45_000_000n * E18 };
const boardAnswer = (wei: bigint | string) => ({ data: { klerosCounters: [{ tokenStaked: String(wei) }] } });

function serve(plan: Plan = {}) {
  const requests: { url: string; method: string; body?: string; headers?: Readonly<Record<string, string>> }[] = [];
  const fetch: ApyFetch = async (url, init) => {
    requests.push({
      url,
      method: init.method ?? "GET",
      ...(init.body ? { body: init.body } : {}),
      ...(init.headers ? { headers: init.headers } : {}),
    });
    let answer: Answer;
    if (url === BOARD[1] || url === BOARD[100]) {
      const chain = url === BOARD[1] ? 1 : 100;
      answer = plan.board && chain in plan.board ? plan.board[chain] : boardAnswer(BOARD_STAKED[chain]);
    } else {
      const entry = url.slice(`${GATEWAY}/ipfs/`.length);
      const model = FILES[entry];
      answer = plan.files && entry in plan.files ? plan.files[entry] : model && fileJson(model);
      if (answer === undefined) answer = "fail";
    }
    if (answer === "hang") return new Promise(() => undefined);
    return { ok: answer !== "fail", json: async () => answer };
  };
  return { fetch, requests };
}

function setup(plan: Plan = {}, supply?: bigint) {
  const answers =
    supply === undefined
      ? []
      : [{ chainId: 1, to: addresses[1].pinakion, data: calldata("totalSupply()"), result: words(supply) }];
  const { config: base, calls } = fixtureConfig(answers);
  const config: CourtConfig = { ...base, ipfsGateway: GATEWAY, klerosboardUrls: BOARD };
  const server = serve(plan);
  const options = (clock = OCTOBER_2026, extra: Partial<ApyOptions> = {}): ApyOptions => ({
    fetch: server.fetch,
    clock: { now: () => clock },
    manifest: MANIFEST,
    ...extra,
  });
  return { config, calls, requests: server.requests, options };
}

const pnk = (wei: bigint) => Number(formatEther(wei));

/** The rule written out: share × reward × (1 + target − both / supply) / staked × 12 × 100. */
function expected(p: {
  chainId: 1 | 100;
  months: number;
  claimable: readonly bigint[];
  supply: bigint;
  both: readonly [bigint, bigint];
  staked: bigint;
}): number {
  const target = Math.min(0.5, 0.33 + Math.max(0, p.months) * 0.002);
  const reward = pnk(p.claimable.reduce((sum, value) => sum + value, 0n));
  const rate = (pnk(p.both[0]) + pnk(p.both[1])) / pnk(p.supply);
  const chainReward = (p.chainId === 100 ? 0.1 : 0.9) * reward * (1 + target - rate);
  return (chainReward / pnk(p.staked)) * 12 * 100;
}

const SEPTEMBER = [FILES["QmEthB/snapshot-2026-09.json"], FILES["QmGnoB/xdai-snapshot-2026-09.json"]] as FileModel[];
const septemberClaimable = SEPTEMBER.map((file) => file.claimable);

beforeEach(() => {
  vi.stubGlobal("fetch", () => {
    throw new Error("the global fetch is never used in these tests");
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("readApy: the previous app's rule", () => {
  it("in October uses September's files of both chains and klerosboard's totals", async () => {
    const { config, options, requests } = setup();
    for (const chainId of [1, 100] as const) {
      const result = await readApy(config, chainId, options());
      expect(result).toEqual({
        status: "ok",
        chainId,
        percent: expected({
          chainId,
          months: 13,
          claimable: septemberClaimable,
          supply: 750_000_000n * E18,
          both: [BOARD_STAKED[1], BOARD_STAKED[100]],
          staked: BOARD_STAKED[chainId],
        }),
      });
    }
    const files = requests.filter((request) => request.method === "GET").map((request) => request.url);
    expect(new Set(files)).toEqual(
      new Set([`${GATEWAY}/ipfs/QmEthB/snapshot-2026-09.json`, `${GATEWAY}/ipfs/QmGnoB/xdai-snapshot-2026-09.json`]),
    );
  });

  it("in January uses the December files of the year before", async () => {
    const manifest = { "1": ["QmEthD/snapshot-2026-12.json"], "100": ["QmGnoD/xdai-snapshot-2026-12.json"] };
    const { config, options, requests } = setup({
      files: {
        "QmEthD/snapshot-2026-12.json": fileJson({ claimable: 1n * E18, staked: 1n, supply: 750_000_000n * E18 }),
        "QmGnoD/xdai-snapshot-2026-12.json": fileJson({ claimable: 2n * E18, staked: 1n }),
      },
    });
    const result = await readApy(config, 1, options(new Date(2027, 0, 20).getTime(), { manifest }));
    expect(result.status).toBe("ok");
    expect(requests.filter((r) => r.method === "GET").map((r) => r.url.split("/").pop())).toEqual([
      "snapshot-2026-12.json",
      "xdai-snapshot-2026-12.json",
    ]);
  });

  it("falls back to the month before when the previous month has no file on either chain", async () => {
    const manifest = { "1": MANIFEST["1"].slice(0, 2), "100": MANIFEST["100"].slice(0, 2) };
    const { config, options, requests } = setup();
    const result = await readApy(config, 1, options(new Date(2026, 10, 3).getTime(), { manifest }));
    expect(result.status).toBe("ok");
    expect(requests.filter((r) => r.method === "GET").map((r) => r.url.split("/").pop())).toEqual([
      "snapshot-2026-09.json",
      "xdai-snapshot-2026-09.json",
    ]);
  });

  it("counts a month whose file exists on one chain only", async () => {
    const manifest = { "1": MANIFEST["1"], "100": MANIFEST["100"].slice(0, 2) };
    const { config, options } = setup();
    const result = await readApy(config, 1, options(new Date(2026, 10, 3).getTime(), { manifest }));
    const october = FILES["QmEthC/snapshot-2026-10.json"] as FileModel;
    expect(result).toMatchObject({
      status: "ok",
      percent: expected({
        chainId: 1,
        months: 14,
        claimable: [october.claimable],
        supply: october.supply as bigint,
        both: [BOARD_STAKED[1], BOARD_STAKED[100]],
        staked: BOARD_STAKED[1],
      }),
    });
  });

  it("is unavailable with no file for either month, reading nothing", async () => {
    const { config, options, requests } = setup();
    expect(await readApy(config, 1, options(new Date(2027, 0, 15).getTime()))).toEqual({
      status: "unavailable",
      chainId: 1,
      reason: "no-month-file",
    });
    expect(requests).toEqual([]);
  });

  it("takes the supply from the Ethereum file only", async () => {
    const { config, options } = setup({
      files: {
        "QmGnoB/xdai-snapshot-2026-09.json": fileJson({ ...(SEPTEMBER[1] as FileModel), supply: 5n * E18 }),
      },
    });
    const result = await readApy(config, 100, options());
    expect(result).toMatchObject({
      percent: expected({
        chainId: 100,
        months: 13,
        claimable: septemberClaimable,
        supply: 750_000_000n * E18,
        both: [BOARD_STAKED[1], BOARD_STAKED[100]],
        staked: BOARD_STAKED[100],
      }),
    });
  });

  it("reads PNK's totalSupply on Ethereum when the Ethereum file has no supply or a supply of 0, for either chain", async () => {
    for (const supply of [undefined, 0n]) {
      const noSupply = {
        ...(SEPTEMBER[0] as FileModel),
        ...(supply === undefined ? { supply: undefined } : { supply }),
      };
      const { config, options, calls } = setup(
        { files: { "QmEthB/snapshot-2026-09.json": fileJson(noSupply) } },
        800_000_000n * E18,
      );
      const result = await readApy(config, 100, options());
      expect(result).toMatchObject({
        status: "ok",
        percent: expected({
          chainId: 100,
          months: 13,
          claimable: septemberClaimable,
          supply: 800_000_000n * E18,
          both: [BOARD_STAKED[1], BOARD_STAKED[100]],
          staked: BOARD_STAKED[100],
        }),
      });
      expect(calls.filter((call) => call.method === "eth_call").map((call) => call.chainId)).toEqual([1]);
    }
  });

  it("does not read totalSupply when the Ethereum file has a supply", async () => {
    const { config, options, calls } = setup({}, 800_000_000n * E18);
    await readApy(config, 1, options());
    expect(calls).toEqual([]);
  });

  it("uses the 0.1 share on Gnosis and 0.9 on Ethereum", async () => {
    const { config, options } = setup();
    const ethereum = await readApy(config, 1, options());
    const gnosis = await readApy(config, 100, options());
    if (ethereum.status !== "ok" || gnosis.status !== "ok") throw new Error("not ok");
    expect(gnosis.percent * pnk(BOARD_STAKED[100]) * 9).toBeCloseTo(ethereum.percent * pnk(BOARD_STAKED[1]), 9);
  });

  it("raises the target 0.002 a month from September 2025 and stops at 0.5", async () => {
    const manifest = {
      "1": ["QmEthX/snapshot-2025-08.json", "QmEthY/snapshot-2035-12.json"],
      "100": ["QmGnoX/xdai-snapshot-2025-08.json", "QmGnoY/xdai-snapshot-2035-12.json"],
    };
    const file = fileJson({ claimable: 3_000_000n * E18, staked: 1n, supply: 750_000_000n * E18 });
    const files = Object.fromEntries([...manifest["1"], ...manifest["100"]].map((entry) => [entry, file]));
    const { config, options } = setup({ files });
    const base = {
      chainId: 1 as const,
      claimable: [3_000_000n * E18, 3_000_000n * E18],
      supply: 750_000_000n * E18,
      both: [BOARD_STAKED[1], BOARD_STAKED[100]] as const,
      staked: BOARD_STAKED[1],
    };
    expect(await readApy(config, 1, options(new Date(2025, 8, 10).getTime(), { manifest }))).toMatchObject({
      percent: expected({ ...base, months: 0 }),
    });
    expect(await readApy(config, 1, options(new Date(2036, 0, 10).getTime(), { manifest }))).toMatchObject({
      percent: expected({ ...base, months: 124 }),
    });
    expect(expected({ ...base, months: 124 })).toBe(expected({ ...base, months: 100 }));
  });
});

describe("readApy: total staked", () => {
  it("POSTs klerosboard's tokenStaked query once per chain", async () => {
    const { config, options, requests } = setup();
    await readApy(config, 1, options());
    const posts = requests.filter((request) => request.method === "POST");
    expect(posts.map((post) => post.url)).toEqual([BOARD[1], BOARD[100]]);
    for (const post of posts) {
      expect(JSON.parse(post.body ?? "")).toEqual({ query: "{ klerosCounters { tokenStaked } }" });
      expect(post.headers).toEqual({ Accept: "*/*", "Content-Type": "application/json" });
    }
  });

  it("without klerosboard for the card's chain uses its last manifest file, and that month's file for the sum", async () => {
    for (const failure of ["fail", "hang", { data: {} }, boardAnswer("-5"), boardAnswer("1e24"), { errors: [] }]) {
      const { config, options, requests } = setup({ board: { 100: failure } });
      const result = await readApy(config, 100, options(OCTOBER_2026, { timeoutMs: 20 }));
      const last = FILES["QmGnoC/xdai-snapshot-2026-10.json"] as FileModel;
      expect(result).toMatchObject({
        status: "ok",
        percent: expected({
          chainId: 100,
          months: 13,
          claimable: septemberClaimable,
          supply: 750_000_000n * E18,
          both: [BOARD_STAKED[1], (SEPTEMBER[1] as FileModel).staked],
          staked: last.staked,
        }),
      });
      expect(requests.some((request) => request.url.endsWith("QmGnoC/xdai-snapshot-2026-10.json"))).toBe(true);
    }
  });

  it("without klerosboard for the other chain uses that chain's file of the month", async () => {
    const { config, options } = setup({ board: { 1: "fail" } });
    expect(await readApy(config, 100, options())).toMatchObject({
      percent: expected({
        chainId: 100,
        months: 13,
        claimable: septemberClaimable,
        supply: 750_000_000n * E18,
        both: [(SEPTEMBER[0] as FileModel).staked, BOARD_STAKED[100]],
        staked: BOARD_STAKED[100],
      }),
    });
  });

  it("without klerosboard configured uses the files, sending no POST", async () => {
    const { config, options, requests } = setup();
    const result = await readApy({ ...config, klerosboardUrls: {} }, 1, options());
    expect(result.status).toBe("ok");
    expect(requests.every((request) => request.method === "GET")).toBe(true);
  });

  it("counts a klerosboard total of 0 for the other chain as 0", async () => {
    const { config, options } = setup({ board: { 100: boardAnswer(0n) } });
    expect(await readApy(config, 1, options())).toMatchObject({
      percent: expected({
        chainId: 1,
        months: 13,
        claimable: septemberClaimable,
        supply: 750_000_000n * E18,
        both: [BOARD_STAKED[1], 0n],
        staked: BOARD_STAKED[1],
      }),
    });
  });

  it("is unavailable when both sources of one chain fail", async () => {
    const own = setup({ board: { 100: "fail" }, files: { "QmGnoC/xdai-snapshot-2026-10.json": "fail" } });
    expect(await readApy(own.config, 100, own.options())).toMatchObject({ reason: "read-failed" });
    const other = setup({
      board: { 1: "fail" },
      files: {
        "QmEthB/snapshot-2026-09.json": { totalClaimable: amount(1n), adjustedSupply: amount(750_000_000n * E18) },
      },
    });
    expect(await readApy(other.config, 100, other.options())).toMatchObject({ reason: "read-failed" });
  });

  it("is unavailable at or below 1,000,000 PNK staked on the card's chain, reading nothing more", async () => {
    for (const staked of [1_000_000n * E18, 0n, 999_999n * E18]) {
      const { config, options, requests } = setup({ board: { 1: boardAnswer(staked) } });
      expect(await readApy(config, 1, options())).toEqual({
        status: "unavailable",
        chainId: 1,
        reason: "low-total-staked",
      });
      expect(requests).toHaveLength(1);
    }
    const small = { ...(SEPTEMBER[0] as FileModel), claimable: 100n * E18 };
    const { config, options } = setup({
      board: { 1: boardAnswer(1_000_001n * E18) },
      files: { "QmEthB/snapshot-2026-09.json": fileJson(small) },
    });
    expect((await readApy(config, 1, options())).status).toBe("ok");
  });
});

describe("readApy: unavailable", () => {
  it(`above ${APY_MAX_PERCENT} %, at 0 or below, or not a finite number`, async () => {
    const huge = setup({ board: { 1: boardAnswer(1_000_001n * E18) } }, undefined);
    expect(await readApy(huge.config, 1, huge.options())).toMatchObject({ reason: "out-of-range" });
    const crowded = setup({ board: { 1: boardAnswer(2_000_000_000n * E18) } });
    expect(await readApy(crowded.config, 1, crowded.options())).toMatchObject({ reason: "out-of-range" });
    const noSupply = { ...(SEPTEMBER[0] as FileModel), supply: undefined };
    const infinite = setup({ files: { "QmEthB/snapshot-2026-09.json": fileJson(noSupply) } }, 0n);
    expect(await readApy(infinite.config, 1, infinite.options())).toMatchObject({ reason: "out-of-range" });
  });

  it("on a month file that fails, is not 2xx, is not a snapshot file or has a malformed amount", async () => {
    const entry = "QmEthB/snapshot-2026-09.json";
    for (const answer of [
      "fail",
      "hang",
      "text",
      { averageTotalStaked: amount(1n) },
      { totalClaimable: { hex: "0x" } },
      { totalClaimable: { hex: `0x1${"0".repeat(64)}` } },
      { totalClaimable: amount(1n), adjustedSupply: { hex: "zz" } },
    ]) {
      const { config, options } = setup({ files: { [entry]: answer } });
      expect(await readApy(config, 1, options(OCTOBER_2026, { timeoutMs: 20 }))).toEqual({
        status: "unavailable",
        chainId: 1,
        reason: "read-failed",
      });
    }
  });

  it("when totalSupply is needed and cannot be read", async () => {
    const noSupply = { ...(SEPTEMBER[0] as FileModel), supply: undefined };
    const { config, options } = setup({ files: { "QmEthB/snapshot-2026-09.json": fileJson(noSupply) } });
    expect(await readApy(config, 1, options())).toMatchObject({ reason: "read-failed" });
  });

  it("on testnets and other chains, reading nothing", async () => {
    const { config, options, requests } = setup();
    for (const chainId of [10200, 11155111, 5, "1", undefined])
      expect(await readApy(config, chainId, options())).toEqual({
        status: "unavailable",
        chainId,
        reason: "unsupported-chain",
      });
    expect(requests).toEqual([]);
  });

  it("on a manifest that does not parse", async () => {
    const { config, options } = setup();
    expect(
      await readApy(config, 1, options(OCTOBER_2026, { manifest: { "1": ["../x.json"], "100": [] } })),
    ).toMatchObject({
      reason: "read-failed",
    });
  });

  it("on an injected clock that gives no time, never reading the machine clock", async () => {
    const { config, options, requests } = setup();
    const machine = vi.spyOn(Date, "now");
    try {
      for (const now of [() => undefined, () => Number.NaN, () => "2026-10-15"])
        expect(
          await readApy(config, 1, options(OCTOBER_2026, { clock: { now } as unknown as ApyOptions["clock"] })),
        ).toEqual({ status: "unavailable", chainId: 1, reason: "read-failed" });
      expect(machine).not.toHaveBeenCalled();
    } finally {
      machine.mockRestore();
    }
    expect(requests).toEqual([]);
  });

  it("without an IPFS gateway", async () => {
    const { config, options } = setup();
    expect(await readApy({ ...config, ipfsGateway: undefined }, 1, options())).toMatchObject({ reason: "read-failed" });
  });
});

describe("readApy: requests", () => {
  it("fetches a file once when two steps need it", async () => {
    const { config, options, requests } = setup({ board: { 1: "fail" } });
    await readApy(config, 1, options(new Date(2026, 10, 10).getTime()));
    const urls = requests.map((request) => request.url);
    expect(urls.filter((url) => url.endsWith("QmEthC/snapshot-2026-10.json"))).toHaveLength(1);
  });

  it("abandons a request after the time limit", async () => {
    const { config, options } = setup({ board: { 1: "hang", 100: "hang" } });
    const started = Date.now();
    const result = await readApy(config, 1, options(OCTOBER_2026, { timeoutMs: 30 }));
    expect(result.status).toBe("ok");
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});
