import type { BridgeLocalServer } from "@t3-annotate/protocol/bridge";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { type Environment, summarize } from "../shared/Environment.ts";
import type { DestinationChange, DestinationView } from "../shared/messages.ts";
import { isLocalHostname } from "../shared/pageAddress.ts";
import * as BridgeClient from "./BridgeClient.ts";
import * as EnvironmentStore from "./EnvironmentStore.ts";
import { matchDestination, normalizePath, type SavedChoice } from "./matching.ts";
import type { ShellView } from "./Shell.ts";
import type { SubmissionTarget } from "./Submission.ts";
import * as T3Client from "./T3Client.ts";

const SavedChoices = Schema.Struct({
  environmentId: Schema.optionalKey(Schema.String),
  /** By T3 Code server and the folder the app runs from, so a second worktree keeps its own. */
  folders: Schema.Record(
    Schema.String,
    Schema.Struct({
      project: Schema.NullOr(Schema.String),
      threads: Schema.Record(Schema.String, Schema.String),
    }),
  ),
});
type SavedChoices = typeof SavedChoices.Type;

const NO_CHOICE: SavedChoice = { project: null, threads: {} };

export interface Destination {
  readonly view: DestinationView;
  /** Null when `view.problem` says why nothing can be sent. */
  readonly target: {
    readonly environment: Environment;
    readonly shell: ShellView;
    readonly submission: SubmissionTarget;
  } | null;
}

export class Destinations extends Context.Service<
  Destinations,
  {
    /** Works out the destination for `page` afresh, after saving `change` as the user's choice. */
    readonly resolve: (
      page: URL,
      change?: DestinationChange,
    ) => Effect.Effect<Destination, EnvironmentStore.EnvironmentStoreError>;
  }
>()("@t3-annotate/extension/background/Destinations") {}

const decodeSaved = Schema.decodeUnknownEffect(SavedChoices);

const automaticEnvironment = (environments: ReadonlyArray<Environment>, page: URL) =>
  environments.find(({ httpBaseUrl }) =>
    isLocalHostname(page.hostname)
      ? !T3Client.isRemote(httpBaseUrl)
      : new URL(httpBaseUrl).hostname === page.hostname,
  ) ?? environments[0];

const folderKey = (environment: Environment, server: BridgeLocalServer | null): string => {
  const folder = server?.repository?.worktreeRoot ?? server?.workingDirectory ?? "";
  return `${environment.environmentId} ${normalizePath(folder)}`;
};

const applyChange = (
  saved: SavedChoice,
  change: DestinationChange,
  selectedProject: string | undefined,
): SavedChoice => {
  if (change.project !== undefined) return { ...saved, project: change.project };
  if (change.thread === undefined || selectedProject === undefined) return saved;
  const { [selectedProject]: _previous, ...others } = saved.threads;
  return {
    ...saved,
    threads: change.thread === null ? others : { ...others, [selectedProject]: change.thread },
  };
};

const make = Effect.gen(function* () {
  const store = yield* EnvironmentStore.EnvironmentStore;
  const t3 = yield* T3Client.T3Client;
  const bridge = yield* BridgeClient.BridgeClient;

  const storageKey = (page: URL) => `destination:${page.origin}`;
  const read = (page: URL) =>
    Effect.tryPromise({
      try: () => chrome.storage.local.get<Record<string, unknown>>(storageKey(page)),
      catch: (cause) => new EnvironmentStore.EnvironmentStoreError({ operation: "read", cause }),
    }).pipe(
      Effect.flatMap((stored) =>
        decodeSaved(stored[storageKey(page)]).pipe(
          Effect.orElseSucceed((): SavedChoices => ({ folders: {} })),
        ),
      ),
    );
  const write = (page: URL, saved: SavedChoices) =>
    Effect.tryPromise({
      try: () => chrome.storage.local.set({ [storageKey(page)]: saved }),
      catch: (cause) => new EnvironmentStore.EnvironmentStoreError({ operation: "write", cause }),
    });

  const resolve: Destinations["Service"]["resolve"] = Effect.fn("Destinations.resolve")(function* (
    page,
    change = {},
  ) {
    const environments = yield* store.list;
    const stored = yield* read(page);
    const saved =
      change.environmentId === undefined
        ? stored
        : { ...stored, environmentId: change.environmentId };
    if (saved !== stored) yield* write(page, saved);
    const environment =
      environments.find(({ environmentId }) => environmentId === saved.environmentId) ??
      automaticEnvironment(environments, page);
    const empty: DestinationView = {
      environments: environments.map(summarize),
      environmentId: environment?.environmentId ?? null,
      chosenProject: null,
      automaticProject: null,
      projects: [],
      chosenThread: null,
      automaticThread: null,
      threads: [],
      problem: null,
      command: null,
      fingerprint: null,
    };
    const blocked = (problem: string, command: string | null = null): Destination => ({
      view: { ...empty, problem, command },
      target: null,
    });
    if (environment === undefined) {
      return blocked("Pair T3 Code first: click the t3-annotate icon in Chrome's toolbar.");
    }

    const found = yield* Effect.all(
      { shell: t3.shell(environment), server: bridge.findServer(environment, page) },
      { concurrency: 2 },
    ).pipe(
      Effect.catch((error) =>
        Effect.succeed(
          blocked(
            error.message,
            error._tag === "BridgeUnavailableError" ? BridgeClient.BRIDGE_COMMAND : null,
          ),
        ),
      ),
    );
    if ("view" in found) return found;

    const { shell, server } = found;
    const now = yield* Clock.currentTimeMillis;
    const folder = folderKey(environment, server);
    const before = saved.folders[folder] ?? NO_CHOICE;
    const choice = applyChange(
      before,
      change,
      matchDestination({ shell, server, saved: before, now }).selected?.key,
    );
    if (choice !== before) {
      yield* write(page, { ...saved, folders: { ...saved.folders, [folder]: choice } });
    }

    const match = matchDestination({ shell, server, saved: choice, now });
    const { selected } = match;
    const chosenThread = selected === null ? null : (choice.threads[selected.key] ?? null);
    const view: DestinationView = {
      ...empty,
      chosenProject: choice.project,
      automaticProject: match.automaticProject,
      projects: match.checkouts.map(({ key, title, path, branch }) => ({
        key,
        title,
        path,
        branch,
      })),
      chosenThread,
      automaticThread: match.automaticThread,
      threads: match.threads.map(({ id, title }) => ({ id, title })),
      problem: match.problem,
    };
    if (selected === null || match.problem !== null) return { view, target: null };

    const threadId = chosenThread ?? match.automaticThread;
    const submission: SubmissionTarget =
      threadId === null
        ? { type: "new-thread", project: selected.project, worktreePath: selected.worktreePath }
        : { type: "thread", threadId };
    const fingerprint = [environment.environmentId, selected.key, threadId ?? "new"].join("\n");
    return { view: { ...view, fingerprint }, target: { environment, shell, submission } };
  });

  return Destinations.of({ resolve });
});

export const layer = Layer.effect(Destinations, make);
