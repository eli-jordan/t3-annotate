// Adapted from T3 Code: packages/client-runtime/src/relay/dpopProof.ts and apps/web/src/cloud/dpop.ts.
import { DpopPublicJwk, normalizeDpopHtu } from "@t3tools/shared/dpopCommon";
import * as Cache from "effect/Cache";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Base64Url from "effect/encoding/Base64Url";

const DATABASE_NAME = "t3-annotate";
const KEY_STORE_NAME = "keys";
const KEY_ID = "dpop-proof-key";

interface StoredProofKey {
  readonly privateKey: CryptoKey;
  readonly publicJwk: DpopPublicJwk;
}

export class DpopError extends Schema.TaggedError<DpopError>()("DpopError", {
  operation: Schema.Literals(["open-storage", "read-key", "write-key", "generate-key", "sign"]),
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `The browser could not prepare T3 Code's sign-in key (${this.operation}).`;
  }
}

export interface DpopProofInput {
  readonly method: "GET" | "POST";
  readonly url: string;
  readonly accessToken?: string | undefined;
}

/** Signs RFC 9449 proofs with a private key that never leaves this browser profile. */
export class Dpop extends Context.Service<
  Dpop,
  {
    readonly createProof: (input: DpopProofInput) => Effect.Effect<string, DpopError>;
  }
>()("@t3-annotate/extension/background/Dpop") {}

const decodePublicJwk = Schema.decodeUnknownEffect(DpopPublicJwk);
const utf8 = (value: string) => new TextEncoder().encode(value);
const encodeSegment = (value: unknown) => Base64Url.encode(utf8(JSON.stringify(value)));

const fromRequest = <A>(operation: DpopError["operation"], start: () => IDBRequest<A>) =>
  Effect.callback<A, DpopError>((resume) => {
    const request = start();
    request.addEventListener("error", () =>
      resume(Effect.fail(new DpopError({ operation, cause: request.error }))),
    );
    request.addEventListener("success", () => resume(Effect.succeed(request.result)));
  });

const openDatabase = fromRequest("open-storage", () => {
  const request = indexedDB.open(DATABASE_NAME, 1);
  request.addEventListener("upgradeneeded", () => {
    request.result.createObjectStore(KEY_STORE_NAME);
  });
  return request;
});

const withKeyStore = <A>(
  operation: DpopError["operation"],
  mode: IDBTransactionMode,
  use: (store: IDBObjectStore) => IDBRequest<A>,
) =>
  Effect.acquireUseRelease(
    openDatabase,
    (database) =>
      fromRequest(operation, () =>
        use(database.transaction(KEY_STORE_NAME, mode).objectStore(KEY_STORE_NAME)),
      ),
    (database) => Effect.sync(() => database.close()),
  );

const generateKey = Effect.gen(function* () {
  // Only the private key is non-extractable; WebCrypto always lets the public one be exported.
  const pair = yield* Effect.tryPromise({
    try: () =>
      crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]),
    catch: (cause) => new DpopError({ operation: "generate-key", cause }),
  });
  const jwk = yield* Effect.tryPromise({
    try: () => crypto.subtle.exportKey("jwk", pair.publicKey),
    catch: (cause) => new DpopError({ operation: "generate-key", cause }),
  });
  const publicJwk = yield* decodePublicJwk(jwk).pipe(
    Effect.mapError((cause) => new DpopError({ operation: "generate-key", cause })),
  );
  return { privateKey: pair.privateKey, publicJwk } satisfies StoredProofKey;
});

const loadOrCreateKey = Effect.gen(function* () {
  const stored = yield* withKeyStore(
    "read-key",
    "readonly",
    (store) => store.get(KEY_ID) as IDBRequest<StoredProofKey | undefined>,
  );
  if (stored !== undefined) return stored;
  const created = yield* generateKey;
  yield* withKeyStore("write-key", "readwrite", (store) => store.put(created, KEY_ID));
  return created;
});

const make = Effect.gen(function* () {
  const random = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;
  const keyCache = yield* Cache.makeWith(() => loadOrCreateKey, {
    capacity: 1,
    timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.infinity : Duration.zero),
  });

  const createProof = Effect.fn("Dpop.createProof")(function* (input: DpopProofInput) {
    const key = yield* Cache.get(keyCache, undefined);
    const header = encodeSegment({ typ: "dpop+jwt", alg: "ES256", jwk: key.publicJwk });
    const payload = encodeSegment({
      htm: input.method,
      htu: normalizeDpopHtu(input.url),
      jti: yield* random.uuidV4(),
      iat: Math.floor((yield* Clock.currentTimeMillis) / 1_000),
      ...(input.accessToken === undefined
        ? {}
        : {
            ath: Base64Url.encode(yield* digest.digest(Digest.sha256, utf8(input.accessToken))),
          }),
    });
    const signature = yield* Effect.tryPromise({
      try: () =>
        crypto.subtle.sign(
          { name: "ECDSA", hash: "SHA-256" },
          key.privateKey,
          utf8(`${header}.${payload}`),
        ),
      catch: (cause) => new DpopError({ operation: "sign", cause }),
    });
    return `${header}.${payload}.${Base64Url.encode(new Uint8Array(signature))}`;
  });

  return Dpop.of({ createProof });
});

export const layer = Layer.effect(Dpop, make).pipe(
  Layer.provide(Layer.mergeAll(Digest.layerWebCrypto, SecureRandom.layerWebCrypto)),
);
