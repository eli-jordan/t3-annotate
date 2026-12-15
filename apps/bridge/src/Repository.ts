import type { LocalServerRepository } from "@t3-annotate/protocol/bridge";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

export class Repository extends Context.Service<
  Repository,
  {
    /** The Git checkout holding `directory`, read from disk so Git need not be installed. */
    readonly find: (directory: string) => Effect.Effect<LocalServerRepository | null>;
  }
>()("t3-annotate/Repository") {}

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const read = (file: string) =>
    fileSystem.readFileString(file).pipe(
      Effect.map((text) => text.trim()),
      Effect.orElseSucceed(() => null),
    );

  const branchOf = (gitDirectory: string) =>
    read(path.join(gitDirectory, "HEAD")).pipe(
      Effect.map((head) => /^ref: refs\/heads\/(.+)$/.exec(head ?? "")?.[1] ?? null),
    );

  const find: Repository["Service"]["find"] = Effect.fn("Repository.find")(function* (directory) {
    let root = path.resolve(directory);
    while (true) {
      const git = path.join(root, ".git");
      const type = yield* fileSystem.stat(git).pipe(
        Effect.map((info) => info.type),
        Effect.orElseSucceed(() => null),
      );
      if (type === "Directory") {
        return { worktreeRoot: root, mainCheckout: root, branch: yield* branchOf(git) };
      }
      if (type === "File") {
        const pointer = /^gitdir: (.+)$/m.exec((yield* read(git)) ?? "")?.[1];
        if (pointer === undefined) return null;
        const gitDirectory = path.resolve(root, pointer.trim());
        const common = yield* read(path.join(gitDirectory, "commondir"));
        // A submodule has a `.git` file too, but no `commondir`: it is its own checkout.
        const mainCheckout =
          common === null ? root : path.dirname(path.resolve(gitDirectory, common));
        return { worktreeRoot: root, mainCheckout, branch: yield* branchOf(gitDirectory) };
      }
      const parent = path.dirname(root);
      if (parent === root) return null;
      root = parent;
    }
  });

  return Repository.of({ find });
});

export const layer = Layer.effect(Repository, make);
