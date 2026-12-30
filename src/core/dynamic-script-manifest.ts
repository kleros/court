import type { Hex } from "viem";
import type { CourtChainId } from "./chains.ts";
import { toIpfsPath } from "./ipfs.ts";

/**
 * The dynamic scripts the court runs, reviewed by Kleros, each with the SHA-256 of its bytes and the chains whose
 * disputes may name it. A link that is not listed for the dispute's chain is never downloaded, and a download with
 * another digest is never run (core/dynamic-script.ts). The list changes only with a reviewed commit: it is not a
 * setting, and nothing adds to it while the court runs.
 *
 * To check or add a row: read the script, then take the digest of a copy that was checked against its CID, for example
 * `ipfs cat <path> | sha256sum` on an IPFS node, which checks every block. Never take it from a gateway's answer: that
 * would list whatever the gateway sent. Do not list a script that can answer with a `titles` list that has a gap in it:
 * the checks on the merged case file (core/casefile.ts) skip a missing entry.
 *
 * A row names no contract. A dispute of any contract may use a listed script, because whoever writes a case file
 * already writes its ruling options.
 */

export interface ReviewedScript {
  /** The link as toIpfsPath gives it: a CID or a file inside one. */
  readonly path: string;
  readonly sha256: Hex;
  readonly chains: readonly CourtChainId[];
}

export const REVIEWED_SCRIPTS: readonly ReviewedScript[] = [
  // Dispute Resolver default: only sets the arbitrable interface link
  {
    path: "QmZZHwVaXWtvChdFPG4UeXStKaC9aHamwQkNTEAfRmT2Fj",
    sha256: "0x8efafea3fa9bd1261cf1b5b7588156f7176f396a5310787d9665517fec8346fd",
    chains: [1, 100, 10200, 11155111],
  },
  // Kleros Governor
  {
    path: "QmX9qwsueTCvL7CRVi35BTTh3knDGCg9TFDqn25vth4Tf1",
    sha256: "0xafd2046fb9ddc9a53d6f832b82ed5b999aaa8e96e59a0b6717d44eb949221123",
    chains: [1],
  },
  // PoH and FORK DAO Governors
  {
    path: "QmdpXXmNxmdmLqZCabRUC9bZ65c2BN54EuUTRi5SdtiHQ4",
    sha256: "0xfec1f9ec7d00207b21dde1310dd84993e794b97e27fc5eb2dd292d93bd9a2025",
    chains: [1, 100],
  },
  // Linguo
  {
    path: "QmchWC6L3dT23wwQiJJLWCeS1EDnDYrLcYat93C4Lm4P4E/linguo-dynamic-script.js",
    sha256: "0xbc7a664d75dae4c489257669f54276221c48b5f3d6640a16b88cfceacf101997",
    chains: [1],
  },
  // Override used for dispute 1621
  {
    path: "Qmf1k727vP7qZv21MDB8vwL6tfVEKPCUQAiw8CTfHStkjf",
    sha256: "0x7685e20154ed18efd228475fac1c53757fdff237a5672fd8cd7cbb50d1a1aa1c",
    chains: [1],
  },
  // Reality.eth question renderers of the Kleros Reality proxies. Known proxies skip the script and derive the question
  // on-chain instead; these entries keep the remaining ones working.
  {
    path: "QmQGMR6MyC851poYVyBfGthzmCdvTuRFKp1UDB19p89Gcn/bundle.js",
    sha256: "0x9ebdf44bff7f4781a468e56214433796d293edb7aeb55a1bc7f98e793fea1783",
    chains: [1, 10200, 11155111],
  },
  {
    path: "QmWWsDmvjhR9UVRgkcG75vAKzfK3vB85EkZzudnaxwfAWr/bundle.js",
    sha256: "0x517700b11bfa96051b8a77774ff66fa308cdb1b92abcd7b9c0f5ea24b5f7354e",
    chains: [1, 100],
  },
  {
    path: "QmSsM1ks9Q9xAd26uWxR3Sm1ZowpsEA49Vpvs6sWTBWjeg/realitio.js",
    sha256: "0xea7ad77ca3d3f8a06d2714c90eca89663be071574485f9fe4a773873d01ec6b3",
    chains: [1, 11155111],
  },
  {
    path: "QmTtFgmyfNiWdde5pVa2h75rfesvSxp8i4wbSmuAieWx9o/realitio.js",
    sha256: "0xb68f4c4f8f6acebed9b12a66c1ff7f125878dae5d1644f8794606f877b1a8ab9",
    chains: [1],
  },
  {
    path: "QmeiJ8pJofPcdTUCP1xaty9gtKpFisn8pDhUXcx9hqLV5u/realitio.js",
    sha256: "0xa4f53e92816b51e97d2f55310d41c59a7622626d1d3ab094d49918c474c09a79",
    chains: [1],
  },
  {
    path: "QmUkK86cStWBMTrutUonZ8FXqtYbYNqVQuALmiqSZzWu2z",
    sha256: "0xa5a9c9484745275526cba3946bf8af043ce6e17af5725cb37d2a6970d636ed08",
    chains: [1],
  },
  {
    path: "QmV7rEebupW9vE4YYmsu2zcdrd6waa5f22mNaYxBkdrNtc",
    sha256: "0xc17163d40c416241d0b20aa2320a8225fb8e793e5a11591bec9e1ae30baf56e8",
    chains: [1, 11155111],
  },
  {
    path: "QmaZ3KtWQD7k7BSSabp94YVWLNz8NVJfABhNYFuSjMjsAQ",
    sha256: "0xd286ee952ed03f865de2ea9998a677d3f408b4cad6e6a3c9da0f7747e4a35395",
    chains: [1, 11155111],
  },
  {
    path: "QmYSZCxJ7Pf1mcnZ8JgdrietQUmzhAXdiVQccCevsphPEx",
    sha256: "0x28d27cd26b5e01f63d7908964e751f7f9ae5da286be22e5cf1fdbe52e4fb3db5",
    chains: [1, 11155111],
  },
  {
    path: "QmcRGGmzzxSvXaajMCFYErZb5knuexoaDCZhJ5rSHRbcvw",
    sha256: "0x27bb809ffed2a29ba8fca6698c8ee71807a4b11f80166e447a70718c9583426c",
    chains: [1, 11155111],
  },
  {
    path: "QmNhs2mo7t8pydn7gg6ycrtT4mhfvhARLEoyMYgs9SDkH2",
    sha256: "0x9bb992071277b226c9534b1abf65dc89c5b5fcc75a57141ebec2f6542d511359",
    chains: [1],
  },
  {
    path: "QmdvYb3qDJzig6FS6ckEEq2LEGxD4mq8En2UwVF3v28YEh",
    sha256: "0x86d509f6ce3fb88f228015cfc9856c92b11a9df40aac92454913bd3726df65a7",
    chains: [1],
  },
  {
    path: "Qmd4urnZbkk4X9eDk4yYZyqx6ZJJAAkE4TRjiCorVEqq8z",
    sha256: "0x67521d000cbad00487798aade06241f421583b7e593ae060633ddebe6cbd6da3",
    chains: [1],
  },
  // Linguo
  {
    path: "QmPAHCRtSU844fdjNoEws8AgTpzzwsYwMF2wydtpvXAcoZ/linguo-script.js",
    sha256: "0x66cd6397639df6a9d6d46086d28cf19ca6e51a18b958a88706f22de54ddd2418",
    chains: [100],
  },
  // Reality.eth (its links end with the slash)
  {
    path: "QmRnwMuc7kGipQkjzPY9jhcttRhebPRYwEvBVGTjmkMwe9/",
    sha256: "0x87eb99c8a08c335a033d023451d0f1a1b18bf2e4ab1e5fac50a6b3144972663e",
    chains: [100],
  },
  // Reality.eth test proxies
  {
    path: "QmP7B4xpied747pkTcAQp77Zt8omFGi6QLKpg1ZqL6FFrZ/realitio.js",
    sha256: "0x7462b17b943b79c78545ea585ef52813482364d32ac663d96ba6d53e9ae4e826",
    chains: [11155111],
  },
  {
    path: "QmP7AfDnaKmrgsbyvWUvmqhmBFdAkp1d9JYCmGFQzCdgfx",
    sha256: "0x8117625094a5ad10035e59d8985f12b3c700f281e8ced8dc9b28bc7bbfb1e889",
    chains: [11155111],
  },
  {
    path: "QmTHDAeLoprCRPbZSw4ZhJaByPshWtmqANhokU83MCtvDx",
    sha256: "0xb9d4fe7f14e442323276f56b4b2a617c1403d13776bb3df90944a6465290172d",
    chains: [11155111],
  },
  {
    path: "QmNVgPBVRsP7ZcFn8Tr2LkVhNzTwJGv6YaaaQt65DnDA6e",
    sha256: "0x2e9a459bc5e1aa71859d4854a2e076ce35374ac91c0ed5380452ec123f4a5b7a",
    chains: [11155111],
  },
  {
    path: "QmaG5RFGXp5gbu4EeA2nidFa1ks4qnFNDrET9WpDetKpXr",
    sha256: "0x7adb4ee6f1ad8a62a50cd2e1c57c2fa39f45ffe2f2ce6a47116da06bcb119d8d",
    chains: [11155111],
  },
  {
    path: "QmUzmW5FUGKw4Lo8BgUxCYCNhoSyKCBZarEfAiQotcK1Na",
    sha256: "0x7e8718dcb60353e971690f5b554c4086431fa29c87370adae486af2665f972c5",
    chains: [11155111],
  },
  {
    path: "QmRqZ56yvPeWR42RqobUqHpxMixV5kfqrEEpBYuMSgKqoa",
    sha256: "0xf4f18febc5ca9e318fe843ba4a1bc27cca2747c84498ba694f5cfca97597ef79",
    chains: [11155111],
  },
  {
    path: "QmdVnfWp5gicN1rR5YDPSc23PHW7nEwbaJmwfZwCWGbak5",
    sha256: "0x6977951ed0d5e3f77a903dcba5536158be1db916f126f0058f52feafde6277bb",
    chains: [11155111],
  },
  {
    path: "QmakfDSvTqvAfrUsMQ3NMcAcUQvphASUjrb6F9TCTfDu77",
    sha256: "0x02a20e9df91426ebbf4b8b17bcef7ab0b097d94d0f68a5e92b395527fd3b0e5c",
    chains: [11155111],
  },
  // Curate test lists
  {
    path: "QmZ8gHDHenMHZ6WWCHTF3tn2NEhiP15Q5JK7kSCq1SM8x6",
    sha256: "0x36c4360df2e8cae16d989bb5802dfa6e0d314a640d80f9e300c359a786355c56",
    chains: [11155111],
  },
  {
    path: "QmVmXuzGMapNGkpS2zyT8PCKd1qMFCSGUoEUQgfzpxJhZc",
    sha256: "0x44e093f8dc9307532d81615b889331804d6eb8df77e70016ffa8f3a9ee96cc77",
    chains: [11155111],
  },
];

/** P42: the script Mainnet dispute 1621 runs in place of the one its case file names. */
const DISPUTE_1621_SCRIPT = "Qmf1k727vP7qZv21MDB8vwL6tfVEKPCUQAiw8CTfHStkjf";

/**
 * The script to run for the link `uri` of a dispute's case file; undefined when the link is not listed for the
 * dispute's chain. Paths match exactly, letter case and a trailing slash included. Mainnet dispute 1621 gets its
 * replacement, and only when its own link is listed.
 */
export function reviewedScript(chainId: CourtChainId, disputeId: bigint, uri: unknown): ReviewedScript | undefined {
  if (typeof uri !== "string") return undefined;
  const listed = (path: string) =>
    REVIEWED_SCRIPTS.find((script) => script.path === path && script.chains.includes(chainId));
  const declared = listed(toIpfsPath(uri));
  return declared && chainId === 1 && disputeId === 1621n ? listed(DISPUTE_1621_SCRIPT) : declared;
}
