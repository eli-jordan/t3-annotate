import {
  AuthAccessTokenResult,
  AuthAccessTokenType,
  AuthEnvironmentBootstrapTokenType,
  type AuthEnvironmentScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthTerminalOperateScope,
  AuthTokenExchangeGrantType,
  type AuthWebSocketTicketUse,
  ORCHESTRATION_PROTOCOL_HEADER,
  ORCHESTRATION_PROTOCOL_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_VERSION_TEXT,
} from "@t3tools/contracts";
import { isLoopbackHost } from "@t3tools/shared/preview";
import { encodeOAuthScope } from "@t3tools/shared/oauthScope";
import { readPairingAppLink, resolveRemotePairingTarget } from "@t3tools/shared/remote";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Socket from "effect/socket/Socket";

import { type Environment, renewalDue } from "../shared/Environment.ts";
import * as Dpop from "./Dpop.ts";
import * as EnvironmentStore from "./EnvironmentStore.ts";
import { ShellView } from "./Shell.ts";
import { T3RpcGroup } from "./T3Rpc.ts";

const REQUEST_TIMEOUT = "15 seconds";
const CLIENT_LABEL = "t3-annotate (Chrome)";

export class PairingLinkInvalidError extends Schema.TaggedError<PairingLinkInvalidError>()(
  "PairingLinkInvalidError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "That isn't a T3 Code pairing link. Create one in T3 Code under Settings → Sharing & access, or with `t3 pair`.";
  }
}

export class PairingLinkUsedError extends Schema.TaggedError<PairingLinkUsedError>()(
  "PairingLinkUsedError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "That pairing link has expired or was already used. Create a new one and paste it here.";
  }
}

export class EnvironmentUnreachableError extends Schema.TaggedError<EnvironmentUnreachableError>()(
  "EnvironmentUnreachableError",
  { label: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Could not reach T3 Code (${this.label}). Check that it is running.`;
  }
}

export class EnvironmentSignInError extends Schema.TaggedError<EnvironmentSignInError>()(
  "EnvironmentSignInError",
  { label: Schema.String, status: Schema.Number },
) {
  override get message(): string {
    return `T3 Code (${this.label}) no longer accepts this pairing. Pair it again from the toolbar icon.`;
  }
}

export class EnvironmentRejectedError extends Schema.TaggedError<EnvironmentRejectedError>()(
  "EnvironmentRejectedError",
  {
    label: Schema.String,
    operation: Schema.String,
    status: Schema.optional(Schema.Number),
    detail: Schema.optional(Schema.String),
  },
) {
  override get message(): string {
    const reason =
      this.detail ?? (this.status === undefined ? "no reason given" : `HTTP ${this.status}`);
    return `T3 Code (${this.label}) refused to ${this.operation}: ${reason}`;
  }
}

export class EnvironmentResponseError extends Schema.TaggedError<EnvironmentResponseError>()(
  "EnvironmentResponseError",
  { label: Schema.String, operation: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `T3 Code (${this.label}) answered in a form this extension doesn't know. Update t3-annotate or T3 Code.`;
  }
}

export type T3ClientError =
  | EnvironmentUnreachableError
  | EnvironmentSignInError
  | EnvironmentRejectedError
  | EnvironmentResponseError
  | Dpop.DpopError;

const DescriptorView = Schema.Struct({
  environmentId: Schema.String,
  label: Schema.String,
  capabilities: Schema.Struct({ accessTokenRenewal: Schema.optionalKey(Schema.Boolean) }),
});
const TicketView = Schema.Struct({ ticket: Schema.String });
const FailureView = Schema.Struct({ message: Schema.String });

type T3Rpc = RpcClient.FromGroup<typeof T3RpcGroup>;

export class T3Client extends Context.Service<
  T3Client,
  {
    /** Exchanges a pairing link for a renewable session and stores it. */
    readonly pair: (
      pairingUrl: string,
    ) => Effect.Effect<
      Environment,
      | T3ClientError
      | PairingLinkInvalidError
      | PairingLinkUsedError
      | EnvironmentStore.EnvironmentStoreError
    >;
    /** Renews every stored session that is due, so an idle browser stays paired. */
    readonly renewDue: Effect.Effect<void>;
    readonly shell: (environment: Environment) => Effect.Effect<ShellView, T3ClientError>;
    /** An RPC client on its own socket, open until the scope closes. */
    readonly rpc: (environment: Environment) => Effect.Effect<T3Rpc, T3ClientError, Scope.Scope>;
    readonly upload: (
      environment: Environment,
      input: {
        readonly relativeUrl: string;
        readonly mimeType: string;
        readonly bytes: Uint8Array;
      },
    ) => Effect.Effect<void, T3ClientError>;
    /** A one-use WebSocket URL for raw TCP to a loopback port on the T3 Code machine. */
    readonly tunnelUrl: (
      environment: Environment,
      port: number,
    ) => Effect.Effect<string, T3ClientError>;
  }
>()("@t3-annotate/extension/background/T3Client") {}

export const isRemote = (httpBaseUrl: string) => !isLoopbackHost(new URL(httpBaseUrl).hostname);

/** The tunnel scope reaches any port on the T3 Code machine, so only remote pairings ask for it. */
const scopesFor = (httpBaseUrl: string): ReadonlyArray<AuthEnvironmentScope> => [
  AuthOrchestrationReadScope,
  AuthOrchestrationOperateScope,
  ...(isRemote(httpBaseUrl) ? [AuthTerminalOperateScope] : []),
];

const make = Effect.gen(function* () {
  const http = yield* HttpClient.HttpClient;
  const dpop = yield* Dpop.Dpop;
  const store = yield* EnvironmentStore.EnvironmentStore;
  const webSocketConstructor = yield* Socket.WebSocketConstructor;

  const execute = Effect.fn("T3Client.execute")(function* (
    request: HttpClientRequest.HttpClientRequest,
    input: { readonly label: string; readonly operation: string },
  ) {
    const response = yield* http.execute(request).pipe(
      Effect.timeout(REQUEST_TIMEOUT),
      Effect.mapError((cause) => new EnvironmentUnreachableError({ label: input.label, cause })),
    );
    if (response.status >= 200 && response.status < 300) return response;
    if (response.status === 401) {
      return yield* new EnvironmentSignInError({ label: input.label, status: response.status });
    }
    const detail = yield* HttpClientResponse.schemaBodyJson(FailureView)(response).pipe(
      Effect.map((body) => body.message),
      Effect.orElseSucceed(() => undefined),
    );
    return yield* new EnvironmentRejectedError({ ...input, status: response.status, detail });
  });

  const decode = <S extends Schema.Top>(
    schema: S,
    response: HttpClientResponse.HttpClientResponse,
    input: { readonly label: string; readonly operation: string },
  ) =>
    HttpClientResponse.schemaBodyJson(schema)(response).pipe(
      Effect.mapError((cause) => new EnvironmentResponseError({ ...input, cause })),
    );

  const describe = Effect.fn("T3Client.describe")(function* (httpBaseUrl: string) {
    const input = { label: new URL(httpBaseUrl).host, operation: "describe itself" };
    const response = yield* execute(
      HttpClientRequest.get(new URL("/.well-known/t3/environment", httpBaseUrl)),
      input,
    );
    return yield* decode(DescriptorView, response, input);
  });

  const exchange = Effect.fn("T3Client.exchange")(function* (input: {
    readonly httpBaseUrl: string;
    readonly label: string;
    readonly credential: string;
    readonly credentialType: typeof AuthEnvironmentBootstrapTokenType | typeof AuthAccessTokenType;
    /** Asked for when pairing; a renewal keeps the session's own, and T3 Code refuses one that names any. */
    readonly scopes?: ReadonlyArray<string>;
    readonly proofOfPossession: boolean;
  }) {
    const operation = { label: input.label, operation: "pair" };
    const url = new URL("/oauth/token", input.httpBaseUrl).toString();
    const request = HttpClientRequest.post(url).pipe(
      HttpClientRequest.bodyUrlParams({
        grant_type: AuthTokenExchangeGrantType,
        subject_token: input.credential,
        subject_token_type: input.credentialType,
        requested_token_type: AuthAccessTokenType,
        ...(input.scopes === undefined ? {} : { scope: encodeOAuthScope(input.scopes) }),
        client_label: CLIENT_LABEL,
        client_device_type: "desktop",
      }),
      HttpClientRequest.setHeaders(
        input.proofOfPossession ? { dpop: yield* dpop.createProof({ method: "POST", url }) } : {},
      ),
    );
    const issuedAt = yield* Clock.currentTimeMillis;
    const token = yield* decode(
      AuthAccessTokenResult,
      yield* execute(request, operation),
      operation,
    );
    return {
      accessToken: token.access_token,
      tokenType: token.token_type,
      scopes: token.scope.split(" "),
      issuedAt,
      expiresAt: issuedAt + token.expires_in * 1_000,
    };
  });

  const pair: T3Client["Service"]["pair"] = Effect.fn("T3Client.pair")(function* (pairingUrl) {
    const target = yield* Effect.try({
      try: () =>
        resolveRemotePairingTarget({ pairingUrl: readPairingAppLink(pairingUrl) ?? pairingUrl }),
      catch: (cause) => new PairingLinkInvalidError({ cause }),
    });
    const descriptor = yield* describe(target.httpBaseUrl);
    const session = yield* exchange({
      httpBaseUrl: target.httpBaseUrl,
      label: descriptor.label,
      credential: target.credential,
      credentialType: AuthEnvironmentBootstrapTokenType,
      scopes: scopesFor(target.httpBaseUrl),
      proofOfPossession: descriptor.capabilities.accessTokenRenewal === true,
    }).pipe(
      Effect.catchTags({
        EnvironmentSignInError: (cause) => Effect.fail(new PairingLinkUsedError({ cause })),
      }),
    );
    const environment: Environment = {
      environmentId: descriptor.environmentId,
      label: descriptor.label,
      httpBaseUrl: target.httpBaseUrl,
      ...session,
    };
    yield* store.save(environment);
    return environment;
  });

  // One renewal at a time, so two callers never spend the same token.
  const renewing = yield* Semaphore.make(1);

  /** The stored session, renewed when due; a failed renewal keeps the old token. */
  const current = Effect.fn("T3Client.current")(function* (environment: Environment) {
    // The caller's copy may hold a token another caller has since replaced.
    const latest = Option.getOrElse(
      yield* store.get(environment.environmentId).pipe(Effect.orElseSucceed(Option.none)),
      () => environment,
    );
    if (!renewalDue(latest, yield* Clock.currentTimeMillis)) return latest;
    return yield* exchange({
      httpBaseUrl: latest.httpBaseUrl,
      label: latest.label,
      credential: latest.accessToken,
      credentialType: AuthAccessTokenType,
      proofOfPossession: true,
    }).pipe(
      Effect.map((session): Environment => ({ ...latest, ...session })),
      Effect.tap((renewed) => store.save(renewed).pipe(Effect.ignore)),
      Effect.tapError((error) => Effect.logWarning(`Could not renew ${latest.label}`, error)),
      Effect.orElseSucceed(() => latest),
    );
  }, Semaphore.withPermit(renewing));

  const renewDue: T3Client["Service"]["renewDue"] = store.list.pipe(
    Effect.flatMap((environments) => Effect.forEach(environments, current, { discard: true })),
    Effect.ignore,
    Effect.withSpan("T3Client.renewDue"),
  );

  const authorize = Effect.fn("T3Client.authorize")(function* (
    environment: Environment,
    request: HttpClientRequest.HttpClientRequest,
    target: { readonly method: "GET" | "POST"; readonly url: string },
  ) {
    const { accessToken, tokenType } = yield* current(environment);
    return HttpClientRequest.setHeaders(request, {
      authorization: `${tokenType} ${accessToken}`,
      [ORCHESTRATION_PROTOCOL_HEADER]: ORCHESTRATION_PROTOCOL_VERSION_TEXT,
      ...(tokenType === "DPoP"
        ? { dpop: yield* dpop.createProof({ ...target, accessToken }) }
        : {}),
    });
  });

  const issueTicket = Effect.fn("T3Client.issueTicket")(function* (
    environment: Environment,
    use: AuthWebSocketTicketUse,
  ) {
    const input = { label: environment.label, operation: "open a connection" };
    const url = new URL(`/api/auth/websocket-ticket/${use}`, environment.httpBaseUrl).toString();
    const request = yield* authorize(environment, HttpClientRequest.post(url), {
      method: "POST",
      url,
    });
    return (yield* decode(TicketView, yield* execute(request, input), input)).ticket;
  });

  const rpcUrl = Effect.fn("T3Client.rpcUrl")(function* (environment: Environment) {
    const ticket = yield* issueTicket(environment, "rpc");
    const url = new URL("/ws", environment.httpBaseUrl);
    const proof =
      environment.tokenType === "DPoP"
        ? yield* dpop.createProof({ method: "GET", url: url.toString(), accessToken: ticket })
        : undefined;
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.searchParams.set(ORCHESTRATION_PROTOCOL_QUERY_PARAM, ORCHESTRATION_PROTOCOL_VERSION_TEXT);
    url.searchParams.set("wsTicket", ticket);
    if (proof !== undefined) url.searchParams.set("dpop", proof);
    return url.toString();
  });

  const shell: T3Client["Service"]["shell"] = Effect.fn("T3Client.shell")(function* (environment) {
    const input = { label: environment.label, operation: "list its threads" };
    const url = new URL("/api/orchestration/shell", environment.httpBaseUrl).toString();
    const request = yield* authorize(environment, HttpClientRequest.get(url), {
      method: "GET",
      url,
    });
    return yield* decode(ShellView, yield* execute(request, input), input);
  });

  const rpc: T3Client["Service"]["rpc"] = Effect.fn("T3Client.rpc")(function* (environment) {
    const url = yield* rpcUrl(environment);
    const protocol = yield* Layer.build(
      RpcClient.layerProtocolSocket({ retryTransientErrors: false }).pipe(
        Layer.provide(Socket.layerWebSocket(url, { openTimeout: REQUEST_TIMEOUT })),
        Layer.provide(Layer.succeed(Socket.WebSocketConstructor, webSocketConstructor)),
        Layer.provide(RpcSerialization.layerJson),
      ),
    );
    return yield* RpcClient.make(T3RpcGroup).pipe(Effect.provideContext(protocol));
  });

  const upload: T3Client["Service"]["upload"] = Effect.fn("T3Client.upload")(function* (
    environment,
    { relativeUrl, mimeType, bytes },
  ) {
    // The signature in the path is the credential, as T3 Code's own clients use it.
    const request = HttpClientRequest.post(new URL(relativeUrl, environment.httpBaseUrl)).pipe(
      HttpClientRequest.bodyUint8Array(bytes, mimeType),
    );
    yield* execute(request, { label: environment.label, operation: "store the screenshot" });
  });

  const tunnelUrl: T3Client["Service"]["tunnelUrl"] = Effect.fn("T3Client.tunnelUrl")(
    function* (environment, port) {
      const ticket = yield* issueTicket(environment, "media");
      const url = new URL("/api/preview/tunnel", environment.httpBaseUrl);
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      url.searchParams.set("port", String(port));
      url.searchParams.set("wsTicket", ticket);
      return url.toString();
    },
  );

  return T3Client.of({ pair, renewDue, shell, rpc, upload, tunnelUrl });
});

export const layer = Layer.effect(T3Client, make).pipe(
  Layer.provide(FetchHttpClient.layer),
  // T3 Code prefers a cookie to our token, and Chrome would attach its web app's sign-in cookie.
  Layer.provide(Layer.succeed(FetchHttpClient.RequestInit, { credentials: "omit" })),
  Layer.provide(Socket.layerWebSocketConstructorGlobal),
);
