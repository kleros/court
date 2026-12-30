import { getAddress } from "viem";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CaseFileLoad, CourtConfig, Dispute } from "../../core/index.ts";
import { REALITY_PROXIES } from "../../core/reality-proxies.ts";
import { D } from "../../core/testing/reality-fixture.ts";
import { addresses } from "../../core/testing/rpc-fixture.ts";
import type { CaseSnapshot } from "../../data/index.ts";
import { questionReadFails, realLoad } from "../../test/case/realLoads.ts";
import { caseQuestion, caseView, questionView } from "./caseView.ts";

const GATEWAY = "https://gateway.invalid";
const CID = `Qm${"a".repeat(44)}`;
const CONFIG: CourtConfig = { rpcUrls: { 1: "https://rpc.invalid/1" }, contracts: addresses, ipfsGateway: GATEWAY };
const SNAPSHOT: CaseSnapshot = {
  chainId: 1,
  disputeId: 7n,
  blockNumber: 1n,
  dispute: { arbitrated: "0x00000000000000000000000000000000000aB1e0" } as unknown as Dispute,
};

const FILE = {
  title: "Case",
  description: "What happened",
  evidenceDisplayInterfaceURI: "https://display.example.org/index.html",
  arbitrableInterfaceURI: "https://app.example.org/item/1",
  fileURI: `/ipfs/${CID}/policy.pdf`,
  fileTypeExtension: "pdf",
  realityQuestion: {
    status: "malformed",
    reason: "extra-params",
    source: "template",
    divergent: true,
    invalidText: true,
    title: "Did it happen?",
  },
};

const load = (caseFile: unknown): CaseFileLoad => ({
  status: "verified",
  caseFile,
  problems: [],
  fromCache: false,
  ignoredLogs: 0,
});
const view = (caseFile: unknown) => caseView(CONFIG, SNAPSHOT, load(caseFile));

const EMPTY = {
  title: undefined,
  description: undefined,
  display: undefined,
  application: undefined,
  document: undefined,
};
const NO_QUESTION = {
  status: undefined,
  reason: undefined,
  source: undefined,
  divergent: false,
  invalidText: false,
  title: undefined,
};

describe("a case file as the card shows it", () => {
  it("has every field of a whole file", () => {
    expect(view(FILE)).toEqual({
      title: "Case",
      description: "What happened",
      display: { kind: "elsewhere", url: "https://display.example.org/index.html" },
      application: "https://app.example.org/item/1",
      document: { uri: `/ipfs/${CID}/policy.pdf`, fileType: "pdf" },
    });
    expect(questionView(load(FILE))).toEqual(FILE.realityQuestion);
  });

  const WRONG = [5, true, {}, { trim: 1 }, ["https://app.example.org/"], null, undefined, "", "  \n"];

  for (const [field, part] of [
    ["title", "title"],
    ["description", "description"],
    ["evidenceDisplayInterfaceURI", "display"],
    ["arbitrableInterfaceURI", "application"],
    ["fileURI", "document"],
  ] as const)
    it(`leaves out a ${field} that is not text, and keeps the rest`, () => {
      const whole = view(FILE);
      for (const value of WRONG) expect(view({ ...FILE, [field]: value })).toEqual({ ...whole, [part]: undefined });
    });

  it("leaves out a file type that is not text, and keeps the file", () => {
    for (const fileTypeExtension of WRONG)
      expect(view({ ...FILE, fileTypeExtension }).document).toEqual({ uri: FILE.fileURI, fileType: undefined });
  });

  it("is empty for a file that is no object", () => {
    for (const file of [undefined, null, "a file", 5, []]) {
      expect(view(file)).toEqual(EMPTY);
      expect(questionView(load(file))).toEqual(NO_QUESTION);
    }
  });

  it("reads no part of a question that is in the wrong form", () => {
    for (const realityQuestion of [5, "verified", [], null])
      expect(questionView(load({ realityQuestion }))).toEqual(NO_QUESTION);
    expect(
      questionView(
        load({
          realityQuestion: { status: 1, reason: {}, source: [], divergent: "yes", invalidText: 1, title: { a: 1 } },
        }),
      ),
    ).toEqual(NO_QUESTION);
  });

  it.each([
    ["https://app.example.org/a b", "https://app.example.org/a%20b"],
    [" https://app.example.org ", "https://app.example.org/"],
    [`/ipfs/${CID}/app.html`, undefined],
    ["http://app.example.org/", undefined],
    ["https://user:word@app.example.org/", undefined],
    ["javascript:alert(1)", undefined],
    ["app.example.org", undefined],
  ])("links to the application only at an https address: %s", (arbitrableInterfaceURI, application) => {
    expect(view({ arbitrableInterfaceURI }).application).toBe(application);
  });
});

describe("the question's page on reality.eth", () => {
  const ID = `0x${"5e".repeat(32)}`;
  const VERIFIED = { status: "verified", divergent: false, questionId: ID, title: "Did it happen?" };
  const ASKED = { ...FILE, question: "Did it happen?. In May", realityQuestion: VERIFIED };
  const BASE_USDC = "0x66b796b2b0b811b9a2ae6960546ac2806c158800";
  const OLDER_BASE = "0xf0b37feda6cdf5f78b37e1fbccc24969059f2044";
  const SEPOLIA = "11155111:0x9f58f9bf79f6e82c0737f69a7f0f2ee7e5d788a0";

  const pageOf = (caseFile: unknown, contract = BASE_USDC, chainId: CaseSnapshot["chainId"] = 1) =>
    caseView(
      CONFIG,
      { ...SNAPSHOT, chainId, dispute: { arbitrated: getAddress(contract) } as unknown as Dispute },
      load(caseFile),
    ).questionPage;
  const asked = (changes: object) => ({ ...ASKED, realityQuestion: { ...VERIFIED, ...changes } });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    ["the Base USDC contract", 1, BASE_USDC, "8453/question/0xfa4fcbb87e21ab77ccdfa4d513247dea2be95321"],
    ["the older Base contract", 1, OLDER_BASE, "8453/question/0x2f39f464d16402ca3d8527da89617b73de2f60e8"],
    [
      "the Sepolia contract of BSC Testnet",
      11155111,
      SEPOLIA.slice("11155111:".length),
      "97/question/0x16e0a06b00020764f3f50bd2e03d73da0253a6ea",
    ],
  ] as const)("is named for a case of %s, whether or not its file names a page", (_name, chainId, contract, place) => {
    const page = `https://reality.eth.limo/#!/network/${place}-${ID}`;
    expect(pageOf(ASKED, contract, chainId)).toBe(page);
    expect(pageOf({ ...ASKED, evidenceDisplayInterfaceURI: undefined }, contract, chainId)).toBe(page);
  });

  it("is named for the contracts the registry gives useNativeDisplay, for the older Base one and for no other", () => {
    const marked = Object.keys(REALITY_PROXIES).filter((key) => REALITY_PROXIES[key]?.useNativeDisplay);
    expect(marked.sort()).toEqual([SEPOLIA, `1:${BASE_USDC}`]);
    for (const key of Object.keys(REALITY_PROXIES)) {
      const [chainId, contract = ""] = key.split(":");
      const page = pageOf(ASKED, contract, Number(chainId) as CaseSnapshot["chainId"]);
      expect([key, page !== undefined]).toEqual([key, [...marked, `1:${OLDER_BASE}`].includes(key)]);
    }
    expect(pageOf(ASKED, BASE_USDC, 100)).toBeUndefined();
    expect(pageOf(ASKED, SNAPSHOT.dispute.arbitrated)).toBeUndefined();
  });

  it.each([
    ["is malformed", { status: "malformed" }],
    ["is unverified", { status: "unverified" }],
    ["has no status", { status: undefined }],
    ["is divergent", { divergent: true }],
    ["does not say whether it is divergent", { divergent: undefined }],
    ["has no id", { questionId: undefined }],
    ["has a short id", { questionId: ID.slice(0, -2) }],
    ["has a long id", { questionId: `${ID}00` }],
    ["has an id with more before it", { questionId: `0x00-${ID}` }],
    ["has an id in other digits", { questionId: `0x${"zz".repeat(32)}` }],
    ["has an id that is not text", { questionId: 5 }],
    ["has an id in a list", { questionId: [ID] }],
    ["has an id with no text form", { questionId: { toString: null } }],
    ["has no title", { title: undefined }],
    ["has another title than the shown question", { title: "In May" }],
  ])("is not named when the question %s", (_state, changes) => {
    expect(pageOf(asked(changes))).toBeUndefined();
  });

  it("is not named without a question, or with a title that is blank", () => {
    expect(pageOf({ ...ASKED, question: undefined })).toBeUndefined();
    expect(pageOf({ ...ASKED, realityQuestion: undefined })).toBeUndefined();
    expect(pageOf({ ...asked({ title: " " }), question: " . In May" })).toBeUndefined();
  });

  describe("of a file that brings its own question, id, title and page", () => {
    const OWN = {
      ...FILE,
      question: "Is it another question?",
      realityQuestion: { ...VERIFIED, questionId: `0x${"66".repeat(32)}`, title: "Is it another question?" },
      questionPage: "https://display.example.org/",
      realityChainId: 1,
      reality: "0x5b7dd1e86623548af054a4985f7fc8ccbb554e2c",
    };
    const snapshot = { ...SNAPSHOT, dispute: { arbitrated: getAddress(OLDER_BASE) } as unknown as Dispute };
    const question = {
      template: '{"title": "%s", "type": "bool", "description": "%s"}',
      text: `Did it happen?${D}In May`,
      chainId: 8453,
    } as const;

    it("is that of the question on the chain", async () => {
      const real = await realLoad({ file: OWN, question });
      expect(caseQuestion(real)).toBe("Did it happen?. In May");
      expect(caseView(CONFIG, snapshot, real).questionPage).toBe(
        "https://reality.eth.limo/#!/network/8453/question/0x2f39f464d16402ca3d8527da89617b73de2f60e8-0xd6cca6c5f12455e74f63a58e1094c8f347563cf9158cd59f68797915db45e568",
      );
    });

    it("is not named when the lookup fails", async () => {
      const real = await realLoad({ file: OWN, question, fail: questionReadFails });
      expect(real.reality?.outcome).toBe("unavailable");
      expect(caseView(CONFIG, snapshot, real).questionPage).toBeUndefined();
    });

    it("is not named when the question on the chain has no title", async () => {
      const real = await realLoad({ file: OWN, question: { ...question, text: `${D}In May` } });
      expect(real.reality?.outcome).toBe("derived");
      expect(caseView(CONFIG, snapshot, real).questionPage).toBeUndefined();
    });
  });
});
