// @vitest-environment node
import { encodeFunctionData, encodePacked, getAddress, keccak256, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { klerosLiquidAbi } from "./abis.ts";
import { parseRuling } from "./answer-format.ts";
import { memoryStorage } from "./testing/vote-fixture.ts";
import { voteOracle } from "./testing/vote-oracle.ts";
import {
  SALT_MESSAGE,
  commitHash,
  commitRecordKey,
  committedCaseFile,
  isSecretShape,
  readCommitRecord,
  readStoredSaltSecret,
  readStoredVote,
  saltStorageKey,
  storedShapeOf,
  storedVoteKey,
  storedVoteText,
  voteSalt,
  writeCommitRecord,
  writeSaltSecret,
  writeStoredVote,
} from "./vote-secrets.ts";

const MAX = (1n << 256n) - 1n;
const account = voteOracle.account;
const lower = account.toLowerCase();

describe("salt (M-CUT): the oracle's values under web3 1.5.2", () => {
  it("uses the previous app's message and storage key", () => {
    expect(SALT_MESSAGE).toBe(voteOracle.saltMessage);
    expect(saltStorageKey(lower)).toBe(voteOracle.saltStorageKey);
    expect(saltStorageKey("0x1234")).toBeUndefined();
  });

  it.each(voteOracle.salts.map((row) => [row.disputeId, row.round, row.salt]))(
    "gives the previous app's salt for dispute %s round %s",
    (disputeId, round, salt) => {
      expect(voteSalt(voteOracle.saltSignature, BigInt(disputeId), BigInt(round))).toEqual({ ok: true, salt });
    },
  );

  it("gives the previous app's salt for every stored secret of 0x and an even number of hex digits", () => {
    expect(voteOracle.signatureShapes.map((row) => row.label)).toEqual([
      "65-byte signature (v 27/28)",
      "same signature with v - 27",
      "same signature, hex digits uppercase",
      "64 bytes (no v)",
      "one byte",
      "empty 0x",
    ]);
    for (const row of voteOracle.signatureShapes)
      expect(voteSalt(row.secret, 1678n, 0n)).toEqual({ ok: true, salt: "salt" in row ? row.salt : "" });
  });

  it("refuses a secret that is not 0x and an even number of hex digits (C1: treated as missing)", () => {
    for (const secret of [
      `0X${voteOracle.saltSignature.slice(2)}`,
      voteOracle.saltSignature.slice(0, -1),
      "text",
      "",
      5,
    ])
      expect(voteSalt(secret, 1678n, 0n)).toEqual({ ok: false, error: "invalid-secret" });
  });

  it("gives another salt for the same signature with v - 27 (the signature is used as returned, never normalised)", () => {
    const shapes = Object.fromEntries(voteOracle.signatureShapes.map((row) => [row.label, row]));
    const v27 = shapes["same signature with v - 27"];
    const v = shapes["65-byte signature (v 27/28)"];
    expect(v27 && "salt" in v27 && v && "salt" in v && v27.salt !== v.salt).toBe(true);
  });

  it("refuses numbers that are not uint256 bigints", () => {
    for (const [id, round] of [
      [-1n, 0n],
      [1n << 256n, 0n],
      [1, 0n],
      [1n, "0"],
    ] as const)
      expect(voteSalt(voteOracle.saltSignature, id, round)).toEqual({ ok: false, error: "invalid-number" });
  });
});

describe("commit hash (M-R3)", () => {
  const salt = voteOracle.commits[0]?.salt as Hex;
  const byLabel = Object.fromEntries(voteOracle.commits.map((row) => [row.label, row]));

  it("equals the oracle's soliditySha3(choice, salt) for every canonical value, hashing bigints only", () => {
    const canonical = voteOracle.commits.filter((row) => parseRuling(row.choice).ok);
    expect(canonical.map((row) => row.label)).toEqual([
      '"0"',
      '"1"',
      '"3"',
      "0 (number)",
      "1 (number)",
      "0x + 64 hex digits",
      "0x + 64 hex digits, uppercase",
      '"03"',
    ]);
    for (const row of canonical) {
      const parsed = parseRuling(row.choice);
      expect(parsed.ok && commitHash(parsed.ruling, salt)).toEqual({
        ok: true,
        commit: "commit" in row ? row.commit : "",
      });
    }
  });

  it('gives "0x03", "03" and "3" one hash, the uint 3 (C14); our hash of 0 equals the oracle\'s hash for "" (C20)', () => {
    const three = commitHash(3n, salt);
    expect(three).toEqual({
      ok: true,
      commit: byLabel['"3"'] && "commit" in byLabel['"3"'] ? byLabel['"3"'].commit : "",
    });
    expect(parseRuling("0x03")).toEqual({ ok: true, ruling: 3n });
    expect(parseRuling("03")).toEqual({ ok: true, ruling: 3n });
    const empty = byLabel['"" (hashes as 0)'];
    expect(commitHash(0n, salt)).toEqual({ ok: true, commit: empty && "commit" in empty ? empty.commit : "" });
  });

  it('refuses "", " 2", "2.5", "-1", "abc" and 65 hex digits before hashing (parseRuling), and non-bigint input', () => {
    for (const value of ["", " 2", "2.5", "-1", "abc", `0x${"f".repeat(65)}`])
      expect(parseRuling(value).ok).toBe(false);
    for (const value of [-1n, 1n << 256n, 3, "3", null])
      expect(commitHash(value, salt)).toEqual({ ok: false, error: "invalid-number" });
    expect(commitHash(1n, "0x12")).toEqual({ ok: false, error: "invalid-number" });
  });

  it("equals keccak256(encodePacked(uint256, uint256)) at the edges, the salt as hex or bigint", () => {
    for (const [choice, saltValue] of [
      [0n, 0n],
      [MAX, MAX],
      [1n, 1n << 255n],
      [12345678901234567890n, 98765432109876543210n],
    ] as const) {
      const expected = keccak256(encodePacked(["uint256", "uint256"], [choice, saltValue]));
      expect(commitHash(choice, saltValue)).toEqual({ ok: true, commit: expected });
      expect(commitHash(choice, `0x${saltValue.toString(16).padStart(64, "0")}`)).toEqual({
        ok: true,
        commit: expected,
      });
    }
  });
});

describe("stored vote (C16)", () => {
  it("reads every stored form of the oracle's rows as its ruling", () => {
    for (const row of voteOracle.persisted) {
      const storage = memoryStorage({ [`@kleros/court/${account}/1678/vote`]: row.text });
      const expected = parseRuling(row.readBack);
      expect(expected.ok && readStoredVote(storage, account, 1678n)).toEqual({
        ruling: expected.ok ? expected.ruling : -1n,
        text: row.text,
      });
    }
  });

  it("writes the oracle's text for an option, Refuse, a multiple-select set and a typed answer", () => {
    const text = Object.fromEntries(voteOracle.persisted.map((row) => [row.label, row.text]));
    expect(storedVoteText(2n, storedShapeOf("option"))).toBe(text['decimal "2"']);
    expect(storedVoteText(0n, storedShapeOf("refuse"))).toBe(text['decimal "0"']);
    expect(storedVoteText(11n, storedShapeOf("options"))).toBe(text["0x + 64 hex digits"]);
    for (const kind of ["number", "date", "hash"] as const) expect(storedShapeOf(kind)).toBe("hex");
    expect(storedVoteText(MAX, storedShapeOf("reserved"))).toBe(text["decimal 2^256 - 1"]);
  });

  it("sends the oracle's calldata for each stored form (castVote, castCommit)", () => {
    for (const row of voteOracle.calldata) {
      const [id, voteIDs, value, salt] = row.args as readonly unknown[];
      const ids = (voteIDs as readonly string[]).map(BigInt);
      if (row.fn === "castCommit") {
        const data = encodeFunctionData({
          abi: klerosLiquidAbi,
          functionName: "castCommit",
          args: [BigInt(id as string), ids, value as Hex],
        });
        expect(data).toBe(row.data);
        continue;
      }
      const choice = parseRuling(value);
      const saltValue = typeof salt === "string" ? BigInt(salt) : BigInt(salt as number);
      expect(choice.ok).toBe(true);
      const data = encodeFunctionData({
        abi: klerosLiquidAbi,
        functionName: "castVote",
        args: [BigInt(id as string), ids, choice.ok ? choice.ruling : -1n, saltValue],
      });
      expect(data).toBe(row.data);
    }
  });

  it("reads the key in any letter case: the exact EIP-55 key first, then lowercase, then any other casing", () => {
    const key = `@kleros/court/${account}/7/vote`;
    const mixed = `@kleros/court/0x${lower.slice(2).toUpperCase()}/7/vote`;
    expect(readStoredVote(memoryStorage({ [mixed]: '"3"' }), lower, 7n)?.ruling).toBe(3n);
    expect(readStoredVote(memoryStorage({ [key.toLowerCase()]: '"4"', [mixed]: '"3"' }), lower, 7n)?.ruling).toBe(4n);
    expect(
      readStoredVote(memoryStorage({ [mixed]: '"3"', [key.toLowerCase()]: '"4"', [key]: '"5"' }), lower, 7n)?.ruling,
    ).toBe(5n);
    expect(storedVoteKey(lower, 7n)).toBe(key);
  });

  it("reads stored decimal text with leading zeros past 78 characters as the value it denotes", () => {
    const key = `@kleros/court/${account}/7/vote`;
    for (const [text, ruling] of [
      [`${"0".repeat(78)}5`, 5n],
      [`0${MAX}`, MAX],
      ["0".repeat(79), 0n],
    ] as const) {
      const stored = JSON.stringify(text);
      expect(readStoredVote(memoryStorage({ [key]: stored }), account, 7n)).toEqual({ ruling, text: stored });
    }
    expect(readStoredVote(memoryStorage({ [key]: JSON.stringify("1".repeat(79)) }), account, 7n)).toBeUndefined();
    expect(readStoredVote(memoryStorage({ [key]: JSON.stringify(`00${1n << 256n}`) }), account, 7n)).toBeUndefined();
  });

  it("treats a stored value that does not parse as missing, and uses another casing that does", () => {
    const key = `@kleros/court/${account}/7/vote`;
    expect(readStoredVote(memoryStorage({ [key]: "not json" }), account, 7n)).toBeUndefined();
    expect(readStoredVote(memoryStorage({ [key]: '"abc"' }), account, 7n)).toBeUndefined();
    expect(readStoredVote(memoryStorage({ [key]: '""' }), account, 7n)).toBeUndefined();
    expect(readStoredVote(memoryStorage({ [key]: "1e21" }), account, 7n)).toBeUndefined();
    expect(readStoredVote(memoryStorage({ [key]: "not json", [key.toLowerCase()]: '"2"' }), account, 7n)?.ruling).toBe(
      2n,
    );
    expect(readStoredVote(undefined, account, 7n)).toBeUndefined();
    expect(readStoredVote(memoryStorage(), "not an address", 7n)).toBeUndefined();
  });

  it("writes under the EIP-55 key; a failed or missing storage is a warning value", () => {
    const storage = memoryStorage();
    expect(writeStoredVote(storage, lower as Hex, 9n, 2n, "decimal")).toBeUndefined();
    expect(storage.writes).toEqual([{ key: `@kleros/court/${account}/9/vote`, value: '"2"' }]);
    expect(writeStoredVote(memoryStorage({}, { failWrites: true }), account, 9n, 2n, "decimal")).toEqual({
      kind: "storage-write-failed",
      item: "vote",
    });
    expect(writeStoredVote(undefined, account, 9n, 2n, "decimal")).toEqual({
      kind: "storage-unavailable",
      item: "vote",
    });
  });
});

describe("stored salt secret (M-CUT, C1)", () => {
  it("reads the previous app's stored secret under the EIP-55 key for a lowercase account, and any casing of the key", () => {
    const storage = memoryStorage({ [voteOracle.saltStorageKey]: voteOracle.saltSignature });
    expect(readStoredSaltSecret(storage, lower)).toBe(voteOracle.saltSignature);
    const lowerKey = memoryStorage({ [voteOracle.saltStorageKey.toLowerCase()]: voteOracle.saltSignature });
    expect(readStoredSaltSecret(lowerKey, account)).toBe(voteOracle.saltSignature);
  });

  it("treats a malformed stored secret as missing", () => {
    for (const text of ["0x123", "hello", "0Xab", ""])
      expect(readStoredSaltSecret(memoryStorage({ [voteOracle.saltStorageKey]: text }), account)).toBeUndefined();
    expect(isSecretShape("0x")).toBe(true);
    expect(isSecretShape("0xAbCd")).toBe(true);
  });

  it("stores the secret as returned under the EIP-55 key", () => {
    const storage = memoryStorage();
    expect(writeSaltSecret(storage, lower as Hex, voteOracle.saltSignature)).toBeUndefined();
    expect(storage.writes).toEqual([{ key: voteOracle.saltStorageKey, value: voteOracle.saltSignature }]);
  });
});

describe("commit record (C2, S-B-freeze)", () => {
  const caseFile = { uri: "/ipfs/QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG/file.json", status: "verified" };

  it("is written under its own key and read back", () => {
    const storage = memoryStorage();
    expect(writeCommitRecord(storage, 100, lower, 42n, 1n, caseFile)).toBeUndefined();
    expect(commitRecordKey(100, lower, 42n, 1n)).toBe(`@@kleros/court/commit-record/v1/100/${account}/42/1`);
    expect(storage.writes.map((write) => write.key)).toEqual([`@@kleros/court/commit-record/v1/100/${account}/42/1`]);
    expect(readCommitRecord(storage, 100, account, 42n, 1n)).toEqual({
      caseFileUri: caseFile.uri,
      bindingStatus: "verified",
    });
    expect(readCommitRecord(storage, 100, account, 42n, 0n)).toBeUndefined();
    expect(readCommitRecord(storage, 1, account, 42n, 1n)).toBeUndefined();
  });

  it("keeps the /ipfs/ path form of the URI and a registry question id", () => {
    const storage = memoryStorage();
    writeCommitRecord(storage, 1, account, 5n, 0n, {
      uri: "ipfs://QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG/file.json",
      status: "unverifiable",
      realityQuestionId: "0xabc",
    });
    expect(readCommitRecord(storage, 1, account, 5n, 0n)).toEqual({
      caseFileUri: caseFile.uri,
      bindingStatus: "unverifiable",
      realityQuestionId: "0xabc",
    });
  });

  it("ignores a stored record that does not parse", () => {
    const key = `@@kleros/court/commit-record/v1/1/${account}/5/0`;
    for (const text of ["{", '{"v":2,"caseFileUri":"/ipfs/x","bindingStatus":"verified"}', '{"v":1,"caseFileUri":"x"}'])
      expect(readCommitRecord(memoryStorage({ [key]: text }), 1, account, 5n, 0n)).toBeUndefined();
  });

  it("uses the recorded file when the current load names another one, the current load otherwise", () => {
    const record = { caseFileUri: caseFile.uri, bindingStatus: "verified" };
    expect(committedCaseFile(undefined, { uri: "/ipfs/other" })).toEqual({ source: "current" });
    expect(committedCaseFile(record, { uri: caseFile.uri })).toEqual({ source: "current" });
    expect(committedCaseFile(record, { uri: caseFile.uri.slice(6) })).toEqual({ source: "current" });
    expect(committedCaseFile(record, { uri: "/ipfs/QmOther/file.json" })).toEqual({
      source: "recorded",
      caseFileUri: caseFile.uri,
      reason: "different-file",
    });
    expect(committedCaseFile(record, {})).toMatchObject({ source: "recorded" });
  });

  it("compares the question id for a registry Reality dispute and flags another one", () => {
    const record = { caseFileUri: caseFile.uri, bindingStatus: "verified", realityQuestionId: "0x01" };
    expect(committedCaseFile(record, { uri: "/ipfs/QmOther", realityQuestionId: "0x01" })).toEqual({
      source: "current",
    });
    expect(committedCaseFile(record, { uri: caseFile.uri, realityQuestionId: "0x02" })).toEqual({
      source: "recorded",
      caseFileUri: caseFile.uri,
      reason: "different-question",
    });
  });

  it("never reads a load with no question id as another question: the current load, marked not read", () => {
    const record = { caseFileUri: caseFile.uri, bindingStatus: "verified", realityQuestionId: "0x01" };
    for (const current of [
      { uri: caseFile.uri },
      { uri: caseFile.uri, realityQuestionId: undefined },
      { uri: caseFile.uri, realityQuestionId: null },
      {},
    ])
      expect(committedCaseFile(record, current)).toEqual({ source: "current", question: "not-read" });
    expect(committedCaseFile(record, { uri: caseFile.uri, realityQuestionId: "0x01" })).toEqual({ source: "current" });
  });
});

describe("oracle fixture", () => {
  it("was generated from commit 6df637a with that commit's library versions", () => {
    expect(voteOracle.meta.master).toBe("6df637a");
    expect(voteOracle.meta.libraries).toMatchObject({
      web3: "1.5.2",
      "bignumber.js": "9.0.1",
      "use-persisted-state": "0.3.3",
    });
    expect(getAddress(voteOracle.account)).toBe(voteOracle.account);
  });
});
