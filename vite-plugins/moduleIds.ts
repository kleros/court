import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Plugin, Rolldown } from "vite";

/** Where the list is written, relative to the project root: outside the build output, so it is never published. */
export const MODULE_IDS_FILE = "build-meta/module-ids.json";

interface ModuleIdsChunk {
  /** The chunk's file, relative to the output directory. */
  readonly file: string;
  /** Every module bundled into the chunk, relative to the project root with forward slashes, sorted. */
  readonly modules: readonly string[];
  /** Set on a worker's chunk, which runs in a worker and never on the page. */
  readonly worker?: true;
}

export interface ModuleIdsList {
  readonly chunks: readonly ModuleIdsChunk[];
}

/** The main build's plugin, with the plugin each worker bundle gets (Vite's `worker.plugins`). */
export interface ModuleIdsPlugin extends Plugin {
  /** A plugin for one worker bundle: it adds the bundle's chunks to the list the main build writes. */
  readonly worker: () => Plugin;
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
 * earlier build is deleted when Vite's build starts. A worker is bundled apart from the page, during the main build and
 * in memory, so its chunks come from the plugin `worker()` gives, which Vite runs on each worker bundle; they are
 * listed with `worker: true`.
 */
export function moduleIds(): ModuleIdsPlugin {
  let root = process.cwd();
  let workerChunks: ModuleIdsChunk[] = [];
  const listFile = () => path.join(root, MODULE_IDS_FILE);
  const chunksOf = (bundle: Rolldown.OutputBundle, worker: boolean) =>
    Object.values(bundle).flatMap((output) =>
      output.type === "chunk"
        ? [
            {
              file: output.fileName,
              modules: output.moduleIds.map((id) => relativeModuleId(root, id)).sort(),
              ...(worker ? { worker: true as const } : {}),
            },
          ]
        : [],
    );
  return {
    name: "court:module-ids",
    apply: "build",
    configResolved(config) {
      root = config.root;
    },
    async buildStart() {
      workerChunks = [];
      await rm(listFile(), { force: true });
    },
    async writeBundle(_options, bundle) {
      const chunks = [...chunksOf(bundle, false), ...workerChunks].sort((a, b) => a.file.localeCompare(b.file));
      const list: ModuleIdsList = { chunks };
      await mkdir(path.dirname(listFile()), { recursive: true });
      await writeFile(listFile(), `${JSON.stringify(list, null, 2)}\n`);
    },
    worker: () => ({
      name: "court:module-ids-worker",
      generateBundle(_options, bundle) {
        workerChunks.push(...chunksOf(bundle, true));
      },
    }),
  };
}
