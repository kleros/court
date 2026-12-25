// @vitest-environment node
import { type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { checkBuyPnk, planBuyPnk, readBuyPnkQuote, sendBuyPnk } from "./buy-pnk.ts";
import { parsePnkAmount } from "./staking.ts";
import { createStakeSession } from "./staking-send.ts";
import { planConvert, sendConvert, sendDeposit } from "./token-send.ts";
import { checkConvert, convertAvailable, readTokens, stakeTokenId, type GnosisTokens } from "./tokens.ts";
import { fixtureConfig } from "./testing/rpc-fixture.ts";
import { buyAnswers, gnosisAnswers, gnosisChain, gnosisSpec } from "./testing/token-fixture.ts";
import { tokenOracle } from "./testing/token-oracle.ts";
import { fakeClock, recordingWallet } from "./testing/vote-fixture.ts";

// The oracle: the previous app's own token code under web3 1.5.2 (getTokenStats and the deposit generator run on a stub
// chain; the Convert and Buy PNK cards' rules and sends copied verbatim; its token symbols), and a transcription of the
// transfer gate stPNK's withdraw passes through. Each row is either the same as ours or in a named class of difference,
// counted here.

const ACCOUNT = tokenOracle.meta.addresses.account as Hex;
const hash = (n: number): Hex => `0x${n.toString(16).padStart(64, "0")}`;
const lower = (value: string) => value.toLowerCase();

const gnosisRead = (available: bigint): GnosisTokens => ({
  chainId: 100,
  account: ACCOUNT,
  blockNumber: 1n,
  balances: { xPNK: 0n, stPNK: available },
  allowance: 0n,
  stakedTokens: 0n,
  lockedTokens: 0n,
  lockInsolventTransfers: true,
  convertAvailable: available,
});

describe("Convert available against the oracle's token stats and the contract's gate", () => {
  it("P18: reads the oracle's available amount for every state, through readTokens, while the transfer lock is on", async () => {
    expect(tokenOracle.stats).toHaveLength(100);
    for (const row of tokenOracle.stats) {
      const spec = gnosisSpec({
        stPnk: BigInt(row.balance),
        staked: BigInt(row.staked),
        locked: BigInt(row.locked),
        lockInsolventTransfers: true,
      });
      const { config } = fixtureConfig(gnosisAnswers(spec));
      const result = await readTokens(config, 100, ACCOUNT);
      expect(result.ok && result.read.chainId === 100 && result.read.convertAvailable, JSON.stringify(row)).toBe(
        BigInt(row.master.available),
      );
    }
  });

  it("follows the contract while the lock is off: the whole balance (rows where the oracle's figure differs are counted)", () => {
    let differs = 0;
    for (const row of tokenOracle.stats) {
      const ours = convertAvailable(BigInt(row.balance), BigInt(row.staked), BigInt(row.locked), false);
      expect(ours).toBe(BigInt(row.balance));
      if (ours !== BigInt(row.master.available)) differs++;
    }
    expect(differs).toBe(76);
  });

  it("accepts exactly the amounts the contract's withdraw accepts, above 0 (P18 refuses 0, which the gate lets through when solvent)", () => {
    let rows = 0;
    let zeroTheContractAccepts = 0;
    for (const row of tokenOracle.gate) {
      const available = convertAvailable(BigInt(row.balance), BigInt(row.staked), BigInt(row.locked), row.lock);
      for (const [amount, contractAccepts] of row.amounts) {
        rows++;
        const ours = checkConvert(gnosisRead(available), BigInt(amount)).ok;
        if (BigInt(amount) === 0n) {
          expect(ours).toBe(false);
          if (contractAccepts) zeroTheContractAccepts++;
        } else expect(ours, `${JSON.stringify(row)} ${amount}`).toBe(contractAccepts);
      }
    }
    expect(rows).toBe(782);
    expect(zeroTheContractAccepts).toBe(128);
  });
});

describe("the deposit against the previous app's generator", () => {
  it("C13: approves exactly the amount only when the allowance is below it, then deposits it, the same requests in the same order as the oracle; sends nothing when the amount is above the xPNK balance", async () => {
    let sameSends = 0;
    let bothStop = 0;
    for (const row of tokenOracle.deposit) {
      const spec = gnosisSpec({ xPnk: BigInt(row.balance), allowance: BigInt(row.allowance) });
      const chain = gnosisChain(spec);
      const receipts = new Map<string, unknown>();
      const { config } = fixtureConfig(chain.answers, {
        handle: ({ method, params }) =>
          method === "eth_getTransactionReceipt" ? (receipts.get(String(params[0])) ?? null) : undefined,
      });
      let sent = 0;
      const { wallet, log } = recordingWallet(ACCOUNT, {
        chainId: async () => 100,
        send: async (data) => {
          const id = hash(++sent);
          if (data.startsWith("0x095ea7b3")) {
            spec.allowance = BigInt(`0x${data.slice(-64)}`);
            chain.refresh();
          }
          receipts.set(id, { status: "0x1", blockNumber: "0x101", logs: [] });
          return id;
        },
      });
      const session = createStakeSession({ clock: fakeClock() });
      const plan = { chainId: 100, account: ACCOUNT, amount: BigInt(row.amount), approve: true } as const;
      const result = await sendDeposit(session, config, wallet, plan);
      const ours = log.flatMap((entry) =>
        entry.method === "sendTransaction"
          ? [{ to: lower(entry.to), data: lower(entry.data), value: entry.value }]
          : [],
      );
      if (row.error !== null) {
        expect(row.error).toBe("Amount is greater than balance");
        expect(result).toMatchObject({ ok: false, error: "state-changed" });
        expect(ours).toEqual([]);
        bothStop++;
      } else {
        expect(result.ok, JSON.stringify(row)).toBe(true);
        expect(ours).toEqual(row.sends.map(({ to, data }) => ({ to: lower(to), data: lower(data), value: undefined })));
        expect(row.sends.every((send) => send.value === null)).toBe(true);
        sameSends++;
      }
    }
    expect([sameSends, bothStop]).toEqual([38, 19]);
  });
});

describe("the Convert form against the previous app's rules and send", () => {
  const classes = { same: 0, sameSend: 0, zeroOrNegative: 0, maxIsText: 0, noWallet: 0 };

  it("classifies every row: the same decision and withdraw calldata, or a named difference", async () => {
    for (const row of tokenOracle.convert) {
      const oracleAccepts = row.required && row.validator === "pass";
      if (row.available === null) {
        // No wallet: ours has no read and no plan (C12, P35).
        classes.noWallet++;
        continue;
      }
      const parsed = parsePnkAmount(row.text);
      const read = gnosisRead(BigInt(row.available));
      const oursAccepts = parsed.ok && checkConvert(read, parsed.value).ok;
      if (row.maxAvailable === "0" && oracleAccepts !== oursAccepts) {
        // Nothing available (spec 08.9.1, TOKENS-QM2): ours refuses every amount.
        expect(oursAccepts).toBe(false);
        classes.maxIsText++;
        continue;
      }
      if (oracleAccepts && !oursAccepts) {
        // P18: ours refuses an amount of 0 or below.
        expect(BigInt(row.sent as string) <= 0n, row.text).toBe(true);
        expect(parsed.ok && checkConvert(read, parsed.value)).toEqual({ ok: false, error: "not-positive" });
        classes.zeroOrNegative++;
        continue;
      }
      expect(oursAccepts, JSON.stringify(row)).toBe(oracleAccepts);
      classes.same++;
      if (!oursAccepts || !parsed.ok) continue;
      expect(parsed.value).toBe(BigInt(row.sent as string));
      const planned = planConvert({ ...read, balances: { xPNK: 0n, stPNK: parsed.value } }, parsed.value);
      if (!planned.ok) throw new Error("plan");
      const spec = gnosisSpec({ stPnk: parsed.value });
      const { config } = fixtureConfig(gnosisAnswers(spec), {
        handle: ({ method }) =>
          method === "eth_getTransactionReceipt" ? { status: "0x1", blockNumber: "0x101", logs: [] } : undefined,
      });
      const { wallet, log } = recordingWallet(ACCOUNT, { chainId: async () => 100, send: async () => hash(1) });
      await sendConvert(createStakeSession({ clock: fakeClock() }), config, wallet, planned.plan);
      const data = log.flatMap((entry) => (entry.method === "sendTransaction" ? [lower(entry.data)] : []));
      expect(data).toEqual([lower(row.data as string)]);
      classes.sameSend++;
    }
    expect(classes).toEqual({ same: 122, sameSend: 19, zeroOrNegative: 16, maxIsText: 1, noWallet: 27 });
    expect(tokenOracle.convert).toHaveLength(166);
  });
});

describe("Buy PNK against the previous app's card", () => {
  it("C10: quotes the oracle's maximum ETH, fails the same rules (named differences counted) and sends the same swap with the same value", async () => {
    const counts = { rows: 0, unparsed: 0, quoted: 0, hiddenEthRule: 0, sends: 0 };
    for (const row of tokenOracle.buy) {
      if ("error" in row) throw new Error(`oracle row error: ${row.error}`);
      counts.rows++;
      const parsed = parsePnkAmount(row.text);
      const [rule1, rule2, rule3] = row.rules.map((outcome) => outcome === "fail");
      if (!parsed.ok) {
        // "" and "-": ours never parses them (the page shows the parse error); the oracle's first rule fails.
        expect(rule1).toBe(true);
        counts.unparsed++;
        continue;
      }
      const amount = parsed.value;
      const liquidity = BigInt(row.liquidity);
      const costs: [bigint, bigint][] = row.cost === null || row.hideETHSold ? [] : [[amount, BigInt(row.cost)]];
      const receipts = new Map<string, unknown>();
      const { config } = fixtureConfig(buyAnswers({ liquidity, costs }), {
        handle: ({ method, params }) => {
          if (method === "eth_getBalance") return `0x${BigInt(row.ethBalance).toString(16)}`;
          if (method === "eth_getTransactionReceipt") return receipts.get(String(params[0])) ?? null;
          return undefined;
        },
      });
      const result = await readBuyPnkQuote(config, 1, amount, ACCOUNT);
      if (!result.ok) throw new Error(result.error);
      const quote = result.quote;
      if (!row.hideETHSold) {
        expect(quote.maxCost, row.text).toBe(BigInt(row.ETHSold as string));
        counts.quoted++;
      }
      const check = checkBuyPnk(quote);
      const errors = check.ok ? [] : check.errors;
      expect(errors.includes("not-positive"), JSON.stringify(row)).toBe(rule1);
      expect(errors.includes("insufficient-liquidity"), JSON.stringify(row)).toBe(rule3);
      if (row.hideETHSold) {
        // Ours checks the ETH balance only against the amount's own quote; rows where the oracle hides its quote
        // (spec 08.3-08.4) are counted.
        expect(errors.includes("insufficient-eth")).toBe(false);
        if (rule2) counts.hiddenEthRule++;
      } else expect(errors.includes("insufficient-eth"), JSON.stringify(row)).toBe(rule2);
      expect(errors.includes("no-quote")).toBe(false);
      const planned = planBuyPnk(quote);
      expect(planned.ok, JSON.stringify(row)).toBe(row.send !== null);
      if (!planned.ok || row.send === null) continue;
      receipts.set(hash(1), { status: "0x1", blockNumber: "0x101", logs: [] });
      const { wallet, log } = recordingWallet(ACCOUNT, { send: async () => hash(1) });
      const session = createStakeSession({ clock: fakeClock(tokenOracle.meta.nowMs) });
      expect(await sendBuyPnk(session, config, wallet, planned.plan)).toMatchObject({ ok: true });
      const sent = log.flatMap((entry) =>
        entry.method === "sendTransaction"
          ? [{ to: lower(entry.to), data: lower(entry.data), value: entry.value }]
          : [],
      );
      expect(sent).toEqual([
        { to: lower(tokenOracle.meta.addresses.router), data: lower(row.send.data), value: BigInt(row.send.value) },
      ]);
      counts.sends++;
    }
    expect(counts).toEqual({ rows: 98, unparsed: 12, quoted: 52, hiddenEthRule: 7, sends: 24 });
  });
});

describe("token ids against the previous app's symbols (C15)", () => {
  it("names the staked token with the oracle's label for 'PNK' on every court chain", () => {
    for (const [chainId, token, label] of tokenOracle.symbols) {
      if (token !== "PNK" || chainId === 5) continue;
      expect(stakeTokenId(chainId as 1)).toBe(label);
    }
  });
  it("keeps the id xPNK where the previous app labels it PNK on Gnosis and Chiado (the page words it)", () => {
    expect(tokenOracle.symbols.filter(([, token, label]) => token === "xPNK" && label === "PNK")).toEqual([
      [100, "xPNK", "PNK"],
      [10200, "xPNK", "PNK"],
    ]);
  });
});
