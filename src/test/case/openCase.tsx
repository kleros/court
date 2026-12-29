import type { ComponentType } from "react";
import { vi } from "vitest";
// Loaded here, so that comparing a case's answers with each other takes a test no time.
import "../../core/unicode-confusables.ts";
import { AppRoutes } from "../../AppRoutes.tsx";
import {
  courtAnswers,
  courtsCardAnswers,
  serveSubgraph,
  type SubgraphPlan,
} from "../../core/testing/dashboard-fixture.ts";
import type { Answer } from "../../core/testing/rpc-fixture.ts";
import { QueryProvider, ServicesProvider } from "../../data/index.ts";
import type { AppRoutingProps } from "../../routing/index.ts";
import { ConnectProvider } from "../../wallet/index.ts";
import { renderRouting } from "../routing/renderRouting.tsx";
import { createTestWallet } from "../wallet/testWallet.ts";
import { onScreen } from "./caseEnv.ts";
import { A, GATEWAY, JUSTIFICATIONS, LENGTHS, pass, SUBGRAPH, type world } from "./caseWorld.ts";

// The app's routes on a case of the world, without the frame, so every request is the page's own.

/** A file's address; the letter names it (no real content id). */
export const fileUri = (letter: string, name: string) => `/ipfs/Qm${letter.repeat(44)}/${name}`;

const POLICIES: Readonly<Record<string, string>> = {
  0: fileUri("g", "general.json"),
  2: fileUri("t", "technical.json"),
};

/** The General Court and, under it, court 2 with hidden votes, each with its policy's address. */
export const courts = (chainId: 1 | 100 = 1, lengths: Parameters<typeof courtAnswers>[3] = LENGTHS): Answer[] => [
  ...courtAnswers(chainId, 0n, false, lengths),
  ...courtAnswers(chainId, 2n, true, lengths),
  ...courtsCardAnswers(chainId, A, [], {}, POLICIES),
];

/** What would stand for a value nobody read: a zero, a word for none, for missing or for a time that is over. */
export const FALSE_VALUES = /(?<!\d)0(?!\d)|00d|none|\bno\b|missing|not found|waiting|undefined|NaN/i;

interface Served extends SubgraphPlan {
  /** The reasons of the case's rounds, in order; none by default. */
  readonly reasons?: readonly (readonly { readonly voteID: number; readonly justification: string }[])[];
}

/**
 * Answers the policy files of both courts, the display subgraph, without evidence, and the jurors' reasons; any other
 * request fails.
 */
export function serve({ shifts = { rows: [] }, reasons = [] }: Served = {}) {
  const subgraph = serveSubgraph({ shifts });
  const names = new Map([
    [`${GATEWAY}${POLICIES[0]}`, "General Court"],
    [`${GATEWAY}${POLICIES[2]}`, "Technical"],
  ]);
  const down = new Set<string>();
  let reasonsDown = false;
  const fetch = vi.fn((url: string, init?: RequestInit) => {
    if (url === SUBGRAPH)
      return String(init?.body).includes("evidenceGroup")
        ? Promise.resolve(Response.json({ data: { dispute: { evidenceGroup: { evidence: [] } } } }))
        : subgraph.fetch(url, init);
    if (url.startsWith(JUSTIFICATIONS) && !reasonsDown) {
      const query = new URL(url).searchParams;
      const round = Number(query.get("round"));
      const justifications = (reasons[round] ?? []).map((row) => ({
        ...row,
        disputeIDAndAppeal: `${query.get("disputeId")}-${round}`,
      }));
      return Promise.resolve(Response.json({ payload: { justifications } }));
    }
    const name = names.get(url);
    if (name === undefined || down.has(name)) return Promise.reject(new TypeError("Failed to fetch"));
    return Promise.resolve(Response.json({ name }));
  });
  vi.stubGlobal("fetch", fetch);
  return {
    /** Every request sent to a file server. */
    files: () => fetch.mock.calls.map(([url]) => url).filter((url) => url !== SUBGRAPH),
    /** How often the reasons were asked for. */
    asked: () => fetch.mock.calls.filter(([url]) => url.startsWith(JUSTIFICATIONS)).length,
    /** Whether the service of the reasons answers. */
    reasons(up: boolean) {
      reasonsDown = !up;
    },
    /** Whether the policy of the court with this name can be downloaded. */
    policy(name: string, up: boolean) {
      if (up) down.delete(name);
      else down.add(name);
    },
  };
}

interface Opening {
  readonly path?: string;
  /** Default: no wallet. */
  readonly wallet?: ReturnType<typeof createTestWallet>;
  /** The navigation state of the case's history entry. */
  readonly state?: unknown;
  /** The routes that show the case; the app's own by default. */
  readonly Routes?: ComponentType<AppRoutingProps>;
}

export async function openCase(
  { services, client }: Pick<ReturnType<typeof world>, "services" | "client">,
  { path = "/1/cases/7", wallet = createTestWallet(), state, Routes = AppRoutes }: Opening = {},
) {
  onScreen.config = services.config;
  function Routing(props: AppRoutingProps) {
    return (
      <ConnectProvider wallet={props.wallet} onEmbeddedWallet={() => undefined}>
        <QueryProvider client={client}>
          <ServicesProvider services={services}>
            <Routes {...props} />
          </ServicesProvider>
        </QueryProvider>
      </ConnectProvider>
    );
  }
  const view = renderRouting(Routing, { config: wallet.config, entries: [{ pathname: path, state }] });
  await pass(0);
  return view;
}
