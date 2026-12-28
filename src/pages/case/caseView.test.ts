import { describe, expect, it } from "vitest";
import type { CaseFileLoad, CourtConfig, Dispute } from "../../core/index.ts";
import { addresses } from "../../core/testing/rpc-fixture.ts";
import type { CaseSnapshot } from "../../data/index.ts";
import { caseView, questionView } from "./caseView.ts";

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
