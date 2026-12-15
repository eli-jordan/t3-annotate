import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as Repository from "./Repository.ts";

describe("Repository", () => {
  it.effect("links a worktree to its main checkout", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { find } = yield* Repository.Repository;
      const root = yield* fileSystem.makeTempDirectoryScoped();
      const main = path.join(root, "main");
      const worktree = path.join(root, "feature");
      const gitDirectory = path.join(main, ".git", "worktrees", "feature");
      yield* fileSystem.makeDirectory(gitDirectory, { recursive: true });
      yield* fileSystem.makeDirectory(path.join(worktree, "src"), { recursive: true });
      yield* fileSystem.writeFileString(path.join(main, ".git", "HEAD"), "ref: refs/heads/main\n");
      yield* fileSystem.writeFileString(path.join(gitDirectory, "HEAD"), "ref: refs/heads/a/b\n");
      yield* fileSystem.writeFileString(path.join(gitDirectory, "commondir"), "../..\n");
      yield* fileSystem.writeFileString(path.join(worktree, ".git"), `gitdir: ${gitDirectory}\n`);

      expect(yield* find(path.join(worktree, "src"))).toEqual({
        worktreeRoot: worktree,
        mainCheckout: main,
        branch: "a/b",
      });
      expect(yield* find(main)).toEqual({
        worktreeRoot: main,
        mainCheckout: main,
        branch: "main",
      });
    }).pipe(Effect.provide(Repository.layer.pipe(Layer.provideMerge(NodeServices.layer)))),
  );
});
