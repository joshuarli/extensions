import type { CommandOptions } from "./args.ts";
import type { ArchiveDb } from "./archive-db.ts";
import { collectionTarget, storedTarget, type CollectionTarget } from "./store.ts";

export function targetsFor(options: Pick<CommandOptions, "collection" | "targets">, db: ArchiveDb): readonly CollectionTarget[] {
  if (options.targets.length > 0) return options.targets.map((target) => collectionTarget(target, options.collection));
  if (options.collection === "saved") return [collectionTarget(null, "saved")];
  if (options.collection === "tagged") return [];
  return db.listCollections().map((key) => {
    const state = db.collection(key);
    if (state === undefined) throw new Error("Missing collection: " + key);
    return storedTarget(key, state.kind);
  });
}
