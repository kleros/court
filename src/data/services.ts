import {
  createAppealSession,
  createAtlasSession,
  createCaseFileSession,
  createClaimSession,
  createDashboardSession,
  createEvidenceReloads,
  createNotificationSession,
  createStakeSession,
  createVoteSession,
  type AppealSession,
  type AtlasSession,
  type CaseFileSession,
  type ClaimSession,
  type CourtConfig,
  type DashboardSession,
  type EvidenceReloads,
  type NotificationSession,
  type ScriptRunner,
  type StakeSession,
  type VoteSession,
  type VoteStorage,
} from "../core/index.ts";
import { courtConfig } from "../env.ts";
import { runScript } from "../runner/index.ts";
import { createCoreWallet, type CoreWallet, type Wallet } from "../wallet/index.ts";
import { createChainClock, type ChainClock } from "./chainClock.ts";

/** Core's sessions for one document, with the config and wallet they work with. */
export interface Services {
  /** By identity: core keeps per-config state in WeakMaps keyed on it. */
  readonly config: CourtConfig;
  readonly wallet: CoreWallet;
  readonly vote: VoteSession;
  /** The one session of every stake-family send, so they all share its lock per chain and account. */
  readonly stake: StakeSession;
  readonly caseFile: CaseFileSession;
  readonly claims: ClaimSession;
  readonly atlas: AtlasSession;
  readonly notifications: NotificationSession;
  readonly dashboard: DashboardSession;
  readonly appeal: AppealSession;
  readonly evidenceReloads: EvidenceReloads;
  readonly clock: ChainClock;
  /** Runs a case file's dynamic script. Only the case page loads a file with it: a list of cases never runs one. */
  readonly runScript: ScriptRunner;
}

/** Called once per document, outside render. `storage` undefined: nothing is stored or read back. */
export function createServices(config: CourtConfig, storage: VoteStorage | undefined, wallet: CoreWallet): Services {
  const clock = createChainClock();
  return {
    config,
    wallet,
    vote: createVoteSession({ storage }),
    stake: createStakeSession(),
    caseFile: createCaseFileSession({ storage }),
    claims: createClaimSession({ storage }),
    atlas: createAtlasSession({ storage }),
    notifications: createNotificationSession(config, { storage }),
    dashboard: createDashboardSession(config, { now: (chainId) => Date.now() + (clock.offset(chainId) ?? 0) }),
    appeal: createAppealSession(),
    evidenceReloads: createEvidenceReloads(),
    clock,
    runScript,
  };
}

/**
 * The document's sessions over the app's config (by identity) and core's wallet over the document's
 * wagmi config, made once, after the wallet and before the QueryClient.
 */
export function createAppServices(wallet: Pick<Wallet, "config">, storage: VoteStorage | undefined): Services {
  return createServices(courtConfig, storage, createCoreWallet(wallet.config));
}
