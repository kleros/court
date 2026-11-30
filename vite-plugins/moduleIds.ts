import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Plugin } from "vite";

/** Where the list is written, relative to the project root: outside the build output, so it is never published. */
export const MODULE_IDS_FILE = "build-meta/module-ids.json";

interface ModuleIdsChunk {
  /** The chunk's file, relative to the output directory. */
  readonly file: string;
  /** Every module bundled into the chunk, relative to the project root with forward slashes, sorted. */
  readonly modules: readonly string[];
}

export interface ModuleIdsList {
  readonly chunks: readonly ModuleIdsChunk[];
}

/**
 * A module id relative to the project root, so the list names src/... and node_modules/... and never the machine's own
 * directories. Virtual modules (ids that are not file paths) keep their name, without the bundler's leading NUL.
 */
export function relativeModuleId(root: string, id: string): string {
  const name = id.startsWith("\0") ? id.slice(1) : id;
  if (!path.isAbsolute(name)) return name;
  return path.relative(root, name).split(path.sep).join("/");
}

/**
 * Writes the modules of every emitted chunk to MODULE_IDS_FILE under the project root, so scripts/check-bundle.mjs can
 * tell which modules a build shipped by their identity rather than by text that survives minification. The list of an
 * earlier build is deleted when a build starts, so a build that fails leaves none behind.
 */
export function moduleIds(): Plugin {
  let root = process.cwd();
  const listFile = () => path.join(root, MODULE_IDS_FILE);
  return {
    name: "court:module-ids",
    apply: "build",
    configResolved(config) {
      root = config.root;
    },
    async buildStart() {
      await rm(listFile(), { force: true });
    },
    async writeBundle(_options, bundle) {
      const chunks: ModuleIdsChunk[] = [];
      for (const output of Object.values(bundle)) {
        if (output.type !== "chunk") continue;
        const modules = output.moduleIds.map((id) => relativeModuleId(root, id)).sort();
        chunks.push({ file: output.fileName, modules });
      }
      chunks.sort((a, b) => a.file.localeCompare(b.file));
      const list: ModuleIdsList = { chunks };
      await mkdir(path.dirname(listFile()), { recursive: true });
      await writeFile(listFile(), `${JSON.stringify(list, null, 2)}\n`);
    },
  };
}
