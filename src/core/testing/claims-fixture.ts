import { toEventSelector, type Hex } from "viem";
import type { CourtConfig } from "../config.ts";
import { addresses, calldata, fixtureConfig, word, words, type Answer, type FixtureOptions } from "./rpc-fixture.ts";

// Test support only (no app code imports it): MerkleRedeem's answers for the reward claim reads, written word by word
// from the contract source (MerkleRedeem.sol: claimStatus :127-142 and merkleRoots :149-163 return arrays with both
// ends inclusive; weekMerkleRoots :34 and claimed :37 are public getters), never encoded with the ABI under test; a
// snapshot fetch that serves files by URL and records every request; the Claimed log and the claimWeeks calldata
// written from their signatures.

export const ZERO_ROOT: Hex = `0x${"0".repeat(64)}`;

export interface ClaimChainSpec {
  readonly chainId: 1 | 100;
  /** weekMerkleRoots per week. */
  roots: Hex[];
  /** claimed[week][account] per account (any case), one flag per week. */
  status: Record<string, boolean[]>;
}

/** An ABI-encoded dynamic array return value: offset 0x20, length, one word per item. */
const array = (items: readonly (Hex | boolean)[]): Hex => words(0x20, items.length, ...items);

/** Every answer the claim reads can ask for `spec`: claimStatus and merkleRoots for every range begin <= end, and
 * weekMerkleRoots and claimed for every week. */
export function claimAnswers(spec: ClaimChainSpec): Answer[] {
  const { chainId, roots } = spec;
  const to = addresses[chainId].merkleRedeem;
  const answers: Answer[] = [];
  const weeks = roots.length;
  for (let begin = 0; begin < weeks; begin++)
    for (let end = begin; end < weeks; end++)
      answers.push({
        chainId,
        to,
        data: calldata("merkleRoots(uint256,uint256)", begin, end),
        result: array(roots.slice(begin, end + 1)),
      });
  roots.forEach((root, week) =>
    answers.push({ chainId, to, data: calldata("weekMerkleRoots(uint256)", week), result: words(root) }),
  );
  for (const [account, flags] of Object.entries(spec.status)) {
    const holder = account.toLowerCase() as Hex;
    for (let begin = 0; begin < weeks; begin++)
      for (let end = begin; end < weeks; end++)
        answers.push({
          chainId,
          to,
          data: calldata("claimStatus(address,uint256,uint256)", holder, begin, end),
          result: array(Array.from({ length: end - begin + 1 }, (_, i) => flags[begin + i] === true)),
        });
    for (let week = 0; week < weeks; week++)
      answers.push({
        chainId,
        to,
        data: calldata("claimed(uint256,address)", week, holder),
        result: words(flags[week] === true),
      });
  }
  return answers;
}

/** A MerkleRedeem whose state tests change between reads: edit `spec` and call refresh(). */
export function claimChain(spec: ClaimChainSpec) {
  const answers: Answer[] = [];
  const refresh = () => {
    answers.length = 0;
    answers.push(...claimAnswers(spec));
  };
  refresh();
  return { spec, answers, refresh };
}

/** A file body to serve as JSON, or "network error", "hang" (answers only by rejecting once aborted), "not json", or
 * { status } (a non-2xx answer). */
export type FileAnswer = unknown;

/** A snapshot fetch serving `files` by URL (`<gateway>/ipfs/<entry>`); an unplanned URL rejects and is recorded. */
export function serveFiles(gateway: string, files: Readonly<Record<string, FileAnswer>>) {
  const requests: string[] = [];
  const signals: AbortSignal[] = [];
  let active = 0;
  let maxActive = 0;
  const fetch = async (url: string, init: { readonly signal: AbortSignal }) => {
    requests.push(url);
    signals.push(init.signal);
    active++;
    maxActive = Math.max(maxActive, active);
    try {
      await new Promise((resolve) => setTimeout(resolve, 0));
      const entry = url.startsWith(`${gateway}/ipfs/`) ? url.slice(`${gateway}/ipfs/`.length) : undefined;
      if (entry === undefined || !Object.hasOwn(files, entry)) throw new TypeError(`unplanned GET ${url}`);
      const answer = files[entry];
      if (answer === "network error") throw new TypeError("Failed to fetch");
      if (answer === "hang")
        await new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted"))));
      if (answer === "not json") return new Response("<html>not json</html>", { status: 200 });
      if (typeof answer === "object" && answer !== null && "status" in answer && Object.keys(answer).length === 1)
        return new Response(JSON.stringify({ error: true }), { status: (answer as { status: number }).status });
      return new Response(JSON.stringify(answer), { status: 200 });
    } finally {
      active--;
    }
  };
  return {
    fetch,
    requests,
    signals,
    maxActive: () => maxActive,
    /** Requests for one entry. */
    count: (entry: string) => requests.filter((url) => url === `${gateway}/ipfs/${entry}`).length,
  };
}

/** Claimed(address _claimant, uint256 _balance) (MerkleRedeem.sol:31): no indexed field. */
export const CLAIMED_TOPIC = toEventSelector("Claimed(address,uint256)");

export function claimedLog(chainId: 1 | 100, claimant: Hex, balance: bigint) {
  return { address: addresses[chainId].merkleRedeem, topics: [CLAIMED_TOPIC], data: words(claimant, balance) };
}

/** claimWeeks(address _liquidityProvider, (uint256 week, uint256 balance, bytes32[] merkleProof)[] claims)
 * (MerkleRedeem.sol:87-119), written word by word: head (account, offset 0x40), the array (length, one offset per
 * tuple from the array's data start), each tuple (week, balance, offset 0x60, proof length, proof words). */
export function claimWeeksData(
  account: Hex,
  claims: readonly { readonly week: number; readonly balance: bigint; readonly proof: readonly Hex[] }[],
): Hex {
  const tuples = claims.map(({ week, balance, proof }) =>
    [word(week), word(balance), word(0x60), word(proof.length), ...proof.map(word)].join(""),
  );
  let offset = 32 * claims.length;
  const offsets = tuples.map((tuple) => {
    const current = offset;
    offset += tuple.length / 2;
    return word(current);
  });
  const selector = calldata("claimWeeks(address,(uint256,uint256,bytes32[])[])");
  return `${selector}${word(account)}${word(0x40)}${word(claims.length)}${offsets.join("")}${tuples.join("")}`;
}

/** The gateway origin the claim tests configure (never contacted). */
export const TEST_GATEWAY = "gateway";

/** A config for chains 1 and 100 answering `chains` (and `extra`), with TEST_GATEWAY, and a fetch serving `files`. */
export function claimsSetup(
  chains: readonly ClaimChainSpec[],
  files: Readonly<Record<string, FileAnswer>>,
  options: FixtureOptions & { readonly extra?: readonly Answer[] } = {},
) {
  const models = chains.map((spec) => claimChain(spec));
  const answers: Answer[] = [];
  const refresh = () => {
    for (const model of models) model.refresh();
    answers.length = 0;
    answers.push(...models.flatMap((model) => model.answers), ...(options.extra ?? []));
  };
  refresh();
  const { config: base, calls } = fixtureConfig(answers, options);
  const config: CourtConfig = { ...base, ipfsGateway: TEST_GATEWAY };
  const served = serveFiles(TEST_GATEWAY, files);
  return { config, calls, served, answers, refresh, specs: chains };
}
