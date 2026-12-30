import { render, screen, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { readFileSync } from "node:fs";
import { Component, type ErrorInfo, type ReactNode } from "react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { stubTestEnv } from "../test/env.ts";
import { initOptions, sentEnvelopes, sentEvents } from "../test/sentry/stubTransport.ts";

vi.mock("@sentry/browser", async (importOriginal) =>
  (await import("../test/sentry/stubTransport.ts")).withStubTransport(
    await importOriginal<typeof import("@sentry/browser")>(),
  ),
);

const DSN = "https://testpublickey@sentry.invalid/42";
const { version } = JSON.parse(readFileSync("package.json", "utf8")) as {
  version: string;
};

/** Every request the page's fetch made, with the headers the SDK put on it. */
const requests: { url: string; headers: Headers }[] = [];

let sentry: typeof import("./sentry.ts");
let Datepicker: typeof import("../ui/index.ts").Datepicker;
let flush: typeof import("@sentry/browser").flush;
let getIsolationScope: typeof import("@sentry/browser").getIsolationScope;

beforeAll(async () => {
  // src/env.ts reads the settings when it is first imported: by sentry.ts, below.
  stubTestEnv({ REACT_APP_SENTRY_ENDPOINT: DSN, REACT_APP_CONTEXT: "deploy-preview" });
  // The page's fetch is in place before Sentry starts, as the browser's is, so the SDK wraps this one.
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    requests.push({ url, headers: new Headers(input instanceof Request ? input.headers : init?.headers) });
    return Promise.resolve(new Response("{}"));
  });
  sentry = await import("./sentry.ts");
  ({ flush, getIsolationScope } = await import("@sentry/browser"));
  ({ Datepicker } = await import("../ui/index.ts"));
  sentry.initSentry();
});

/** A boundary that reports what it catches through the shell's reporter, as the app's boundaries do. */
class Reporting extends Component<{ readonly children: ReactNode }, { readonly failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override componentDidCatch(error: unknown, errorInfo: ErrorInfo) {
    caught.push(errorInfo);
    sentry.reportRenderError(error, errorInfo);
  }
  override render() {
    return this.state.failed ? null : this.props.children;
  }
}
const caught: ErrorInfo[] = [];

function Throws(): never {
  throw new Error("render-error-sentinel");
}

describe("Sentry with a DSN", () => {
  it("starts once with the DSN, the deploy's name, the release, browser tracing and the default integrations", () => {
    expect(initOptions).toHaveLength(1);
    const [options] = initOptions;
    expect(Object.keys(options ?? {}).sort()).toEqual([
      "beforeBreadcrumb",
      "dsn",
      "environment",
      "integrations",
      "release",
    ]);
    expect(options?.dsn).toBe(DSN);
    expect(options?.environment).toBe("deploy-preview");
    expect(options?.release).toBe(`court@${version}`);
    const integrations = options?.integrations as { readonly name: string }[];
    expect(integrations.map((integration) => integration.name)).toEqual(["BrowserTracing"]);
    // No sample rate and no defaultIntegrations option: the SDK adds its defaults to the integrations above.
    expect(options).not.toHaveProperty("tracesSampleRate");
    expect(options).not.toHaveProperty("defaultIntegrations");
  });

  it("reports a render error once, with each key of React's errorInfo as an extra", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const before = sentEvents().length;
    render(
      <Reporting>
        <Throws />
      </Reporting>,
    );
    await flush(2000);
    // React's development build also runs the failed render inside a DOM event, which the SDK's default integrations
    // report as an unhandled error; React's production build does not. The boundary's report is the handled one.
    const events = (
      sentEvents().slice(before) as {
        exception: { values: { value: string; mechanism: { handled: boolean } }[] };
        extra: Record<string, unknown>;
      }[]
    ).filter((sent) => sent.exception.values.every((value) => value.mechanism.handled));
    expect(events).toHaveLength(1);
    const [event] = events;
    expect(event?.exception.values.map((value) => value.value)).toEqual(["render-error-sentinel"]);
    expect(caught).toHaveLength(1);
    expect(Object.keys(event?.extra ?? {}).sort()).toEqual(Object.keys(caught[0] ?? {}).sort());
    expect(Object.keys(event?.extra ?? {})).toContain("componentStack");
    vi.restoreAllMocks();
  });

  it("reports the embedded wallet as a message that names no account", async () => {
    const before = sentEnvelopes.length;
    sentry.reportEmbeddedWallet();
    await flush(2000);
    const sent = sentEnvelopes.slice(before).join("\n");
    expect(sentEvents().at(-1)?.message).toBe(
      "Connect is off: AppKit registered its embedded wallet, which the Reown dashboard turned on.",
    );
    expect(sent).not.toMatch(/0x[0-9a-fA-F]{40}/);
  });

  it.each<[string, (user: UserEvent, day: HTMLElement) => Promise<void>]>([
    ["a click", (user, day) => user.click(day)],
    [
      "Enter",
      async (user, day) => {
        day.focus();
        await user.keyboard("{Enter}");
      },
    ],
  ])("keeps no day of a calendar, picked by %s, and still the clicks around it", async (how, pick) => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 10, 3, 12) });
    const user = userEvent.setup();
    render(<Datepicker label="Day" defaultValue={null} />);
    const before = sentEvents().length;
    getIsolationScope().clearBreadcrumbs();
    await user.click(screen.getByRole("button"));
    const calendar = within(screen.getByRole("dialog"));
    await pick(user, calendar.getByRole("button", { name: /November 19, 2026/ }));
    expect(calendar.getByRole("button", { name: /November 19, 2026 selected/ })).toBeDefined();
    await user.click(calendar.getAllByRole("button", { name: "Next" })[0] as Element);
    await user.click(calendar.getByRole("button", { name: "Clear" }));
    vi.useRealTimers();
    sentry.reportRenderError(new Error(`a day by ${how}`), { componentStack: "" });
    await flush(2000);
    const [event] = sentEvents().slice(before) as { breadcrumbs?: { category: string; message?: string }[] }[];
    const clicks = (event?.breadcrumbs ?? []).filter(({ category }) => category.startsWith("ui."));
    expect(JSON.stringify(event)).not.toMatch(/November|2026-11|19, 2026/);
    // The button that opens the calendar, and Clear.
    expect(clicks).toHaveLength(2);
  });

  describe("tracing headers", () => {
    it("puts sentry-trace on a request to the page's own origin, the SDK's default target", async () => {
      await fetch("/same-origin");
      const request = requests.find((seen) => seen.url === "/same-origin");
      expect(request?.headers.get("sentry-trace")).toMatch(/^[0-9a-f]{32}-[0-9a-f]{16}/);
    });

    for (const [kind, url] of [
      ["an RPC", "https://rpc-1.invalid/"],
      ["the subgraph", "https://subgraph.invalid/graphql"],
      ["Atlas", "https://atlas.invalid/graphql"],
    ] as const) {
      it(`puts neither sentry-trace nor baggage on a request to ${kind} on another origin`, async () => {
        await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
        const request = requests.find((seen) => seen.url === url);
        expect(request?.headers.get("content-type")).toBe("application/json");
        expect(request?.headers.has("sentry-trace")).toBe(false);
        expect(request?.headers.has("baggage")).toBe(false);
      });
    }

    it("saw each of those requests: each is a fetch breadcrumb of the next report", async () => {
      const before = sentEvents().length;
      sentry.reportRenderError(new Error("breadcrumb-check"), { componentStack: "" });
      await flush(2000);
      const [event] = sentEvents().slice(before) as { breadcrumbs?: { category: string; data?: { url?: string } }[] }[];
      const fetched = (event?.breadcrumbs ?? [])
        .filter((crumb) => crumb.category === "fetch")
        .map((crumb) => crumb.data?.url);
      expect(fetched).toEqual(
        expect.arrayContaining([
          "/same-origin",
          "https://rpc-1.invalid/",
          "https://subgraph.invalid/graphql",
          "https://atlas.invalid/graphql",
        ]),
      );
    });
  });
});
