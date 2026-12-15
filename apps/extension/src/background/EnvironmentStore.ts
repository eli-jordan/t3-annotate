import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { Environment } from "../shared/Environment.ts";

const STORAGE_KEY = "environments";

export class EnvironmentStoreError extends Schema.TaggedError<EnvironmentStoreError>()(
  "EnvironmentStoreError",
  { operation: Schema.Literals(["read", "write"]), cause: Schema.Defect() },
) {
  override get message(): string {
    return `Chrome could not ${this.operation} the paired T3 Code servers.`;
  }
}

/** The paired T3 Code servers, in the order they were paired. */
export class EnvironmentStore extends Context.Service<
  EnvironmentStore,
  {
    readonly list: Effect.Effect<ReadonlyArray<Environment>, EnvironmentStoreError>;
    readonly get: (
      environmentId: string,
    ) => Effect.Effect<Option.Option<Environment>, EnvironmentStoreError>;
    readonly save: (environment: Environment) => Effect.Effect<void, EnvironmentStoreError>;
    readonly remove: (environmentId: string) => Effect.Effect<void, EnvironmentStoreError>;
  }
>()("@t3-annotate/extension/background/EnvironmentStore") {}

const decodeEnvironments = Schema.decodeUnknownEffect(Schema.Array(Environment));

const make = Effect.gen(function* () {
  // Content scripts run beside untrusted pages and never need a token.
  yield* Effect.promise(() =>
    chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" }),
  );

  const list = Effect.tryPromise({
    try: () => chrome.storage.local.get<Record<string, unknown>>(STORAGE_KEY),
    catch: (cause) => new EnvironmentStoreError({ operation: "read", cause }),
  }).pipe(
    Effect.flatMap((stored) => decodeEnvironments(stored[STORAGE_KEY] ?? [])),
    Effect.catchTags({
      SchemaError: (cause) => Effect.fail(new EnvironmentStoreError({ operation: "read", cause })),
    }),
    Effect.withSpan("EnvironmentStore.list"),
  );

  const write = (environments: ReadonlyArray<Environment>) =>
    Effect.tryPromise({
      try: () => chrome.storage.local.set({ [STORAGE_KEY]: environments }),
      catch: (cause) => new EnvironmentStoreError({ operation: "write", cause }),
    });

  return EnvironmentStore.of({
    list,
    get: Effect.fn("EnvironmentStore.get")(function* (environmentId) {
      const environments = yield* list;
      return Option.fromUndefinedOr(
        environments.find((environment) => environment.environmentId === environmentId),
      );
    }),
    save: Effect.fn("EnvironmentStore.save")(function* (environment) {
      const environments = yield* list;
      const index = environments.findIndex(
        (saved) => saved.environmentId === environment.environmentId,
      );
      yield* write(
        index < 0 ? [...environments, environment] : environments.with(index, environment),
      );
    }),
    remove: Effect.fn("EnvironmentStore.remove")(function* (environmentId) {
      const environments = yield* list;
      yield* write(environments.filter((saved) => saved.environmentId !== environmentId));
    }),
  });
});

export const layer = Layer.effect(EnvironmentStore, make);
