import type { PreviewAnnotationPayload, PreviewAnnotationRect } from "@t3tools/contracts";

import type { EnvironmentSummary } from "./Environment.ts";

/** A sent request the page is following. */
export interface PendingRequest {
  readonly environmentId: string;
  readonly threadId: string;
}

export interface ProjectChoice {
  /** The project, plus the worktree when the app runs from a linked one. */
  readonly key: string;
  readonly title: string;
  readonly path: string;
  readonly branch: string | null;
}

export interface ThreadChoice {
  readonly id: string;
  readonly title: string;
}

/** What the Environment, Project and Thread menus show, and where a request would go now. */
export interface DestinationView {
  readonly environments: ReadonlyArray<EnvironmentSummary>;
  readonly environmentId: string | null;
  /** Null where the choice is Auto. */
  readonly chosenProject: string | null;
  readonly automaticProject: string | null;
  readonly projects: ReadonlyArray<ProjectChoice>;
  readonly chosenThread: string | null;
  /** Null when Auto means a new thread. */
  readonly automaticThread: string | null;
  readonly threads: ReadonlyArray<ThreadChoice>;
  /** Why nothing can be sent yet. */
  readonly problem: string | null;
  /** The command that starts a missing bridge. */
  readonly command: string | null;
  /** Names the resolved destination, so a send is blocked when it changed since it was shown. */
  readonly fingerprint: string | null;
}

export interface DestinationChange {
  readonly environmentId?: string;
  /** Null returns to Auto. */
  readonly project?: string | null;
  readonly thread?: string | null;
}

export interface CaptureArea {
  readonly rect: PreviewAnnotationRect | null;
  readonly devicePixelRatio: number;
}

/** Requests from the content script, with the reply each gets. */
export type PageRequests = {
  restore: {
    input: object;
    reply: {
      annotations: ReadonlyArray<PreviewAnnotationPayload>;
      pending: PendingRequest | null;
    };
  };
  draft: { input: { annotations: ReadonlyArray<PreviewAnnotationPayload> }; reply: object };
  capture: { input: CaptureArea; reply: { screenshot: PreviewAnnotationPayload["screenshot"] } };
  destination: { input: { change?: DestinationChange }; reply: DestinationView };
  send: {
    input: {
      requestId: string;
      comment: string;
      annotations: ReadonlyArray<PreviewAnnotationPayload>;
      fingerprint: string;
    };
    reply: { pending: PendingRequest };
  };
  status: { input: { pending: PendingRequest }; reply: { status: string; link: string } };
  dismiss: { input: object; reply: object };
};

/** Requests from the popup and the connections page. */
export type ExtensionRequests = {
  environments: { input: object; reply: { environments: ReadonlyArray<EnvironmentSummary> } };
  pair: { input: { pairingUrl: string }; reply: { environment: EnvironmentSummary } };
  remove: { input: { environmentId: string }; reply: object };
  annotate: { input: { tabId: number }; reply: object };
};

type Requests = PageRequests & ExtensionRequests;
export interface Failure {
  readonly error: string;
}
export type Reply<Op extends keyof Requests> = Requests[Op]["reply"] | Failure;

export const isFailure = (reply: object): reply is Failure => "error" in reply;

/** Asks the service worker. A content script cut off by an extension reload gets a failure. */
export const ask = async <Op extends keyof Requests>(
  op: Op,
  input: Requests[Op]["input"],
): Promise<Reply<Op>> => {
  try {
    return await chrome.runtime.sendMessage({ op, ...input });
  } catch {
    return { error: "Reload this tab to reconnect t3-annotate." };
  }
};

/**
 * `annotate`: the user asked to start or stop picking. `granted`: opening the popup gave this tab
 * screenshot access; a page waiting for it replies true. `environments`: pairings changed.
 */
export interface PageNotice {
  readonly op: "annotate" | "granted" | "environments";
}

export const notifyPage = (tabId: number, op: PageNotice["op"]): Promise<unknown> =>
  chrome.tabs.sendMessage(tabId, { op } satisfies PageNotice, { frameId: 0 });
