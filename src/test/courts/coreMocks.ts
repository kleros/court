import type { Mock } from "vitest";
import type { CourtParams, Juror, PolicyLoad, StakingReadResult, Subcourt, TokenReadResult } from "../../core/index.ts";

// Test support only: the core barrel with the Courts pages' reads replaced, for a test file's vi.mock factory. It
// imports nothing at run time, because the factory runs while the barrel is being mocked.

/** The core reads the Courts pages use, as the test file's hoisted mocks. */
export interface CourtReadMocks {
  readonly readJuror: Mock<(config: unknown, chainId: number, account: string) => Promise<Juror>>;
  readonly readCourtStake: Mock<
    (config: unknown, chainId: number, account: string, courtId: bigint) => Promise<bigint>
  >;
  readonly readCourtParams: Mock<(config: unknown, chainId: number, courtId: bigint) => Promise<CourtParams>>;
  readonly readSubcourt: Mock<(config: unknown, chainId: number, courtId: bigint) => Promise<Subcourt>>;
  readonly readPolicyUri: Mock<(config: unknown, chainId: number, courtId: bigint) => Promise<string>>;
  readonly loadPolicy: Mock<
    (config: unknown, uri: string, options?: { readonly cache?: "reload" }) => Promise<PolicyLoad>
  >;
  readonly readPnkBalance: Mock<(config: unknown, chainId: number, account: string) => Promise<bigint>>;
  readonly getBalance: Mock<(chainId: number, account: string) => Promise<bigint>>;
  /** The Stake press's token balances on Gnosis. */
  readonly readTokens: Mock<(config: unknown, chainId: unknown, account: unknown) => Promise<TokenReadResult>>;
  /** The stake window's staking read. */
  readonly readStaking: Mock<
    (config: unknown, chainId: unknown, account: unknown, court?: unknown) => Promise<StakingReadResult>
  >;
}

/**
 * The core barrel with the Courts pages' reads replaced by `mocks`, for a test file's vi.mock factory; the native
 * balance is the read client's one method the pages use.
 */
export function mockedCore<T extends object>(original: T, mocks: CourtReadMocks): T {
  return {
    ...original,
    readJuror: mocks.readJuror,
    readCourtStake: mocks.readCourtStake,
    readCourtParams: mocks.readCourtParams,
    readSubcourt: mocks.readSubcourt,
    readPolicyUri: mocks.readPolicyUri,
    loadPolicy: mocks.loadPolicy,
    readPnkBalance: mocks.readPnkBalance,
    readTokens: mocks.readTokens,
    readStaking: mocks.readStaking,
    readClient: (_config: unknown, chainId: number) => ({
      getBalance: ({ address }: { readonly address: string }) => mocks.getBalance(chainId, address),
    }),
  };
}
