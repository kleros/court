// @vitest-environment node
import { sha256, toBytes } from "viem";
import { describe, expect, it } from "vitest";
import { REVIEWED_DISPLAYS } from "./evidence-display-list.ts";
import { isContentAddressed, toIpfsPath } from "./ipfs.ts";

describe("the reviewed evidence displays", () => {
  it("are exactly the reviewed pages", () => {
    const displays = REVIEWED_DISPLAYS.map((path) => `/ipfs/${path}`).sort();
    // Computed outside this repository from the reviewed display addresses.
    expect(sha256(toBytes(JSON.stringify(displays)))).toBe(
      "0xe5688c8ea46cf868cde97eae9fa2494d2bd458f262bcf7db185beada59b875bd",
    );
  });

  it("have each page once, by a content address an evidence display can match", () => {
    expect(REVIEWED_DISPLAYS).toHaveLength(26);
    expect(new Set(REVIEWED_DISPLAYS).size).toBe(26);
    for (const path of REVIEWED_DISPLAYS) {
      expect(toIpfsPath(path)).toBe(path);
      expect(isContentAddressed(path)).toBe(true);
      // A directory's address is redirected by the file server, which drops the parameters.
      expect(path).toMatch(/\/index\.html$/);
    }
  });
});
