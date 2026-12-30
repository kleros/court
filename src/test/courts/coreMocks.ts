import { vi, type Mock } from "vitest";
import type {
  CourtCardStake,
  CourtParams,
  JurorCourts,
  PolicyLoad,
  StakingReadResult,
  Subcourt,
  TokenReadResult,
} from "../../core/index.ts";

// The Courts pages' tests' mocks of core and Sentry, and the modules their vi.mock factories return.
// It imports nothing of the app at run time, because a factory loads it while the core barrel is being mocked. The
// mocks are this module's, so one set per test file (vitest runs each file on its own), shared by the file's tests and
// its vi.mock factories.

/** The core reads the Courts pages use, as typed mocks. */
export interface CourtReadMocks {
  /** The Courts page's juror read: its court list and totals. */
  readonly readJurorCourts: Mock<(config: unknown, chainId: number, account: string) => Promise<JurorCourts>>;
  /** A court card's stake read. */
  readonly readCourtCardStake: Mock<
    (config: unknown, chainId: number, account: string, courtId: bigint) => Promise<CourtCardStake>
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

/** The core reads the Courts pages use, and the send; untyped, so a test may answer them with any value. */
export const core = {
  readJurorCourts: vi.fn(),
  readCourtCardStake: vi.fn(),
  readCourtParams: vi.fn(),
  readSubcourt: vi.fn(),
  readPolicyUri: vi.fn(),
  loadPolicy: vi.fn(),
  readPnkBalance: vi.fn(),
  getBalance: vi.fn(),
  readTokens: vi.fn(),
  readStaking: vi.fn(),
  sendStake: vi.fn(),
};

/** `core`'s reads, typed. */
export const mocks = core as unknown as CourtReadMocks;

/** Sentry's reports of a render error and of an embedded wallet. */
export const reports = { render: vi.fn(), embedded: vi.fn() };

/**
 * The core barrel with the Courts pages' reads and the send replaced by this module's mocks, for a test file's vi.mock
 * factory; the native balance is the read client's one method the pages use.
 */
export function mockedCore<T extends object>(original: T): T {
  return {
    ...original,
    readJurorCourts: mocks.readJurorCourts,
    readCourtCardStake: mocks.readCourtCardStake,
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
    // The send itself: a test proves a press never reaches it.
    sendStake: core.sendStake,
  };
}

/** Sentry's module with its two reports replaced by this module's mocks, for a test file's vi.mock factory. */
export function mockedSentry<T extends object>(original: T): T {
  return { ...original, reportRenderError: reports.render, reportEmbeddedWallet: reports.embedded };
}
