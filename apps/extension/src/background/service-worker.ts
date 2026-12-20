import { EnvironmentId, type PreviewAnnotationPayload, ThreadId } from "@t3tools/contracts";
import { hostedThreadLink } from "@t3tools/shared/threadLinks";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { summarize } from "../shared/Environment.ts";
import {
  type ExtensionRequests,
  type Failure,
  notifyPage,
  type PageRequests,
  type PendingRequest,
} from "../shared/messages.ts";
import { annotatablePage } from "../shared/pageAddress.ts";
import * as BridgeClient from "./BridgeClient.ts";
import * as Destinations from "./Destinations.ts";
import * as Dpop from "./Dpop.ts";
import * as EnvironmentStore from "./EnvironmentStore.ts";
import { captureScreenshot } from "./screenshot.ts";
import * as Submission from "./Submission.ts";
import * as T3Client from "./T3Client.ts";
import { annotate, annotateFromShortcut, ensurePicker } from "./tabs.ts";

export class RequestError extends Schema.TaggedError<RequestError>()("RequestError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

const runtime = ManagedRuntime.make(
  Layer.mergeAll(Destinations.layer, Submission.layer).pipe(
    Layer.provideMerge(BridgeClient.layer),
    Layer.provideMerge(T3Client.layer),
    Layer.provideMerge(Layer.mergeAll(Dpop.layer, EnvironmentStore.layer)),
  ),
);
type Services = ManagedRuntime.ManagedRuntime.Services<typeof runtime>;

/** A tab's unsent draft and the request it follows, kept until the tab closes or Chrome quits. */
interface TabState {
  readonly origin: string;
  readonly annotations: ReadonlyArray<PreviewAnnotationPayload>;
  readonly pending: PendingRequest | null;
}

interface PageSender {
  readonly tab: chrome.tabs.Tab;
  readonly tabId: number;
  readonly url: URL;
}

const tabKey = (tabId: number) => `tab:${tabId}`;

const readTab = async (tabId: number, origin: string): Promise<TabState> => {
  const stored = await chrome.storage.session.get<Record<string, TabState>>(tabKey(tabId));
  const state = stored[tabKey(tabId)];
  return state?.origin === origin ? state : { origin, annotations: [], pending: null };
};

const updateTab = ({ tabId, url }: PageSender, change: Partial<TabState>) =>
  Effect.tryPromise({
    try: async () => {
      const state = { ...(await readTab(tabId, url.origin)), ...change };
      await (state.annotations.length === 0 && state.pending === null
        ? chrome.storage.session.remove(tabKey(tabId))
        : chrome.storage.session.set({ [tabKey(tabId)]: state }));
    },
    catch: (cause) =>
      new RequestError({
        message: "This draft is kept only in the page. Send it before reloading.",
        cause,
      }),
  });

type Handlers<Requests extends Record<string, { input: object; reply: object }>, Sender> = {
  readonly [Op in keyof Requests]: (
    input: Requests[Op]["input"],
    sender: Sender,
  ) => Effect.Effect<Requests[Op]["reply"], { readonly message: string }, Services>;
};

const pageHandlers: Handlers<PageRequests, PageSender> = {
  restore: (_input, { tabId, url }) =>
    Effect.promise(() => readTab(tabId, url.origin)).pipe(
      Effect.map(({ annotations, pending }) => ({ annotations, pending })),
    ),
  draft: ({ annotations }, page) => updateTab(page, { annotations }).pipe(Effect.as({})),
  capture: (area, { tab }) =>
    Effect.tryPromise({
      try: () => captureScreenshot(tab, area),
      catch: (cause) =>
        new RequestError({ message: "Chrome has not allowed a screenshot of this tab.", cause }),
    }).pipe(Effect.map((screenshot) => ({ screenshot }))),
  destination: Effect.fn("destination")(function* ({ change }, { url }) {
    const destinations = yield* Destinations.Destinations;
    return (yield* destinations.resolve(url, change)).view;
  }),
  send: Effect.fn("send")(function* ({ requestId, comment, annotations, fingerprint }, page) {
    const destinations = yield* Destinations.Destinations;
    const { view, target } = yield* destinations.resolve(page.url);
    if (target === null) {
      return yield* new RequestError({
        message: view.problem ?? "Choose where to send this first.",
      });
    }
    const { environment, shell } = target;
    const follow = (threadId: string) => {
      const pending = { environmentId: environment.environmentId, threadId };
      return updateTab(page, { annotations: [], pending }).pipe(
        Effect.ignore,
        Effect.as({ pending }),
      );
    };
    // An earlier attempt whose answer was lost: its new thread carries the request's id.
    if (shell.threads.some((thread) => thread.id === requestId)) return yield* follow(requestId);
    if (view.fingerprint !== fingerprint) {
      return yield* new RequestError({
        message: "The destination changed. Check the project and thread, then send again.",
      });
    }
    const submission = yield* Submission.Submission;
    const { threadId } = yield* submission.send({
      environment,
      shell,
      target: target.submission,
      requestId,
      comment,
      annotations,
    });
    return yield* follow(threadId);
  }),
  status: Effect.fn("status")(function* ({ pending }) {
    const store = yield* EnvironmentStore.EnvironmentStore;
    const environment = yield* store.get(pending.environmentId);
    if (Option.isNone(environment)) {
      return yield* new RequestError({ message: "That T3 Code server is no longer paired." });
    }
    const t3 = yield* T3Client.T3Client;
    const { threads } = yield* t3.shell(environment.value);
    return {
      status: threads.find((thread) => thread.id === pending.threadId)?.status ?? "unknown",
      link: hostedThreadLink({
        environmentId: EnvironmentId.make(pending.environmentId),
        threadId: ThreadId.make(pending.threadId),
      }),
    };
  }),
  dismiss: (_input, page) => updateTab(page, { pending: null }).pipe(Effect.ignore, Effect.as({})),
};

const notifyOpenPages = Effect.gen(function* () {
  const tabs = yield* Effect.promise(() => chrome.tabs.query({}));
  yield* Effect.forEach(
    tabs.flatMap(({ id }) => (id === undefined ? [] : [id])),
    // Most tabs have no picker to tell.
    (id) => Effect.promise(() => notifyPage(id, "environments").catch(() => undefined)),
    { concurrency: 8, discard: true },
  );
});

const extensionHandlers: Handlers<ExtensionRequests, undefined> = {
  environments: Effect.fn("environments")(function* () {
    const store = yield* EnvironmentStore.EnvironmentStore;
    return { environments: (yield* store.list).map(summarize) };
  }),
  pair: Effect.fn("pair")(function* ({ pairingUrl }) {
    const t3 = yield* T3Client.T3Client;
    const environment = yield* t3.pair(pairingUrl);
    yield* notifyOpenPages;
    return { environment: summarize(environment) };
  }),
  remove: Effect.fn("remove")(function* ({ environmentId }) {
    const store = yield* EnvironmentStore.EnvironmentStore;
    yield* store.remove(environmentId);
    yield* notifyOpenPages;
    return {};
  }),
  annotate: ({ tabId }) =>
    Effect.tryPromise({
      try: () => annotate(tabId),
      catch: (cause) =>
        new RequestError({ message: "Could not reach this tab. Refresh it, then retry.", cause }),
    }).pipe(Effect.as({})),
};

const answer = (
  handled: Effect.Effect<object, { readonly message: string }, Services>,
  reply: (value: object) => void,
): void => {
  void runtime
    .runPromise(
      handled.pipe(Effect.catch(({ message }) => Effect.succeed<Failure>({ error: message }))),
    )
    .then(reply, (defect: unknown) => {
      console.error(defect);
      reply({ error: "t3-annotate hit an unexpected error. Retry." });
    });
};

chrome.runtime.onMessage.addListener((message: { readonly op: string }, sender, reply) => {
  if (sender.url?.startsWith(chrome.runtime.getURL(""))) {
    const handler = extensionHandlers[message.op as keyof ExtensionRequests];
    answer(handler(message as never, undefined), reply);
    return true;
  }
  const { tab, frameId } = sender;
  const url = annotatablePage(sender.url);
  if (frameId !== 0 || tab?.id === undefined || url === null) return false;
  const handler = pageHandlers[message.op as keyof PageRequests];
  answer(handler(message as never, { tab, tabId: tab.id, url }), reply);
  return true;
});

// A session renews only in the second half of its life, so check it even while nobody annotates.
const RENEWAL_ALARM = "renew-sessions";
const renewDue = () =>
  void runtime.runPromise(
    Effect.gen(function* () {
      yield* (yield* T3Client.T3Client).renewDue;
    }),
  );
void chrome.alarms.get(RENEWAL_ALARM).then(async (alarm) => {
  if (alarm === undefined) await chrome.alarms.create(RENEWAL_ALARM, { periodInMinutes: 5 });
});
chrome.alarms.onAlarm.addListener(({ name }) => {
  if (name === RENEWAL_ALARM) renewDue();
});
chrome.runtime.onStartup.addListener(renewDue);

chrome.commands.onCommand.addListener((command, tab) => {
  if (command === "annotate") void annotateFromShortcut(tab);
});

// A reload or navigation within the app drops the content script; put a kept draft back.
chrome.tabs.onUpdated.addListener((tabId, { status }) => {
  if (status !== "complete") return;
  void chrome.storage.session.get(tabKey(tabId)).then((stored) => {
    if (tabKey(tabId) in stored) return ensurePicker(tabId).catch(() => undefined);
  });
});
chrome.tabs.onRemoved.addListener((tabId) => {
  void chrome.storage.session.remove(tabKey(tabId));
});
