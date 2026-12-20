import type { PreviewAnnotationPayload } from "@t3tools/contracts";

import {
  ask,
  type CaptureArea,
  isFailure,
  type PageNotice,
  type PendingRequest,
} from "../shared/messages.ts";
import { destinationMenus } from "./destinationMenus.ts";
import { createPanelHost } from "./panelHost.ts";
import { cancelPick, startPick } from "./picker.ts";

type Mode = "idle" | "pick" | "permission" | "draft" | "sending" | "status";

const STATUS_INTERVAL_MS = 3_000;
/** A thread that was idle before the send can still read as finished just after it. */
const START_GRACE_MS = 8_000;
const ACTIVE = new Set(["preparing", "starting", "running", "queued"]);
const FINISHED = new Set(["idle", "completed"]);

const summary = (annotation: PreviewAnnotationPayload): string => {
  const targets = annotation.elements.map(
    ({ element }) => element.componentName || element.tagName,
  );
  if (annotation.regions.length > 0) targets.push("Region");
  if (annotation.strokes.length > 0) targets.push("Drawing");
  return annotation.comment || targets.join(", ");
};

const details = (annotation: PreviewAnnotationPayload): string =>
  [
    summary(annotation),
    ...annotation.elements.map(({ element }) => element.selector ?? element.tagName),
    ...annotation.styleChanges.map(({ property, value }) => `${property} → ${value}`),
  ].join("\n");

const attachmentRow = (annotation: PreviewAnnotationPayload, remove: () => void): HTMLElement => {
  const row = document.createElement("div");
  row.className = "row";
  const detail = document.createElement("button");
  detail.className = "detail";
  detail.setAttribute("aria-expanded", "false");
  if (annotation.screenshot) {
    const image = document.createElement("img");
    image.src = annotation.screenshot.dataUrl;
    image.alt = "Screenshot of the marked area";
    detail.append(image);
  }
  const name = document.createElement("span");
  name.textContent = summary(annotation);
  detail.append(name);
  detail.addEventListener("click", () => {
    const expand = detail.getAttribute("aria-expanded") !== "true";
    detail.setAttribute("aria-expanded", String(expand));
    name.textContent = expand ? details(annotation) : summary(annotation);
  });
  const discard = document.createElement("button");
  discard.textContent = "✕";
  discard.setAttribute("aria-label", "Remove attachment");
  discard.addEventListener("click", remove);
  row.append(detail, discard);
  return row;
};

/** `crypto.randomUUID` is missing on plain HTTP pages other than localhost. */
const newRequestId = (): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");

const isShortcut = (event: KeyboardEvent): boolean =>
  (event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey && event.code === "KeyK";

/** False in a content script that an extension reload has cut off. */
const extensionConnected = (): boolean => chrome.runtime?.id !== undefined;

export const openPanel = (restored: {
  readonly annotations: ReadonlyArray<PreviewAnnotationPayload>;
  readonly pending: PendingRequest | null;
}) => {
  const ui = createPanelHost();
  const destination = destinationMenus(ui);
  let annotations = restored.annotations;
  let mode: Mode = "idle";
  let active = restored.pending;
  let activeSince = Date.now();
  let sawActive = false;
  /** Kept while a retry would send exactly the same thing, so it can't run twice. */
  let attempt: { readonly key: string; readonly requestId: string } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Settles the wait for screenshot access: retry the capture, or go on without an image. */
  let resume: ((retry: boolean) => void) | null = null;
  /** Why the draft could not be kept, shown when the dialog opens again. */
  let unsaved: string | null = null;

  // The mode can change while a step waits, so each wait asks again.
  const modeIs = (expected: Mode) => mode === expected;

  const show = (next: Mode, title: string) => {
    clearTimeout(timer);
    mode = next;
    ui.host.setAttribute("aria-label", title);
    const drafting = next === "draft";
    ui.toggle.hidden = next !== "idle";
    ui.toggle.title = "Annotate (Ctrl+Shift+K)";
    ui.panel.hidden = next === "idle" || next === "pick";
    ui.toggleText.textContent = title;
    ui.heading.textContent = title;
    for (const part of [ui.input, ui.items, ui.add, ui.send, ui.destination, ui.minimise]) {
      part.hidden = !drafting;
    }
    ui.close.hidden = drafting;
    ui.link.hidden = true;
    ui.feedback.textContent = "";
  };

  const save = () => {
    attempt = null;
    return ask("draft", { annotations });
  };

  const showDraft = () => {
    if (annotations.length === 0) {
      ui.input.value = "";
      return show("idle", "Annotate");
    }
    show("draft", `${annotations.length} attachment${annotations.length === 1 ? "" : "s"}`);
    ui.send.textContent = "Send to T3";
    ui.items.replaceChildren(
      ...annotations.map((annotation) =>
        attachmentRow(annotation, () => {
          annotations = annotations.filter((other) => other !== annotation);
          void save();
          showDraft();
        }),
      ),
    );
    if (unsaved !== null) ui.feedback.textContent = unsaved;
    else if (annotations.some(({ screenshot }) => screenshot === null)) {
      ui.feedback.textContent = "Missing a screenshot? Press Ctrl+Shift+K to start with one.";
    }
    ui.input.focus({ preventScroll: true });
  };

  const dismiss = () => {
    if (mode === "pick" || mode === "permission") return cancelPick();
    if (active) void ask("dismiss", {});
    active = null;
    if (mode === "draft") show("idle", `Annotate · ${annotations.length}`);
    else showDraft();
  };

  const capture = async (area: CaptureArea): Promise<PreviewAnnotationPayload["screenshot"]> => {
    if (!ui.toggle.hidden) {
      // Keep the Done button out of the picture.
      ui.toggle.hidden = true;
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }
    while (modeIs("pick")) {
      const reply = await ask("capture", area);
      if (!isFailure(reply)) return reply.screenshot;
      if (!modeIs("pick")) return null;
      show("permission", "Screenshot unavailable");
      ui.feedback.textContent =
        "Click the t3-annotate icon in Chrome's toolbar to allow it and retry. Only the marked area is sent.";
      ui.send.hidden = false;
      ui.send.textContent = "Continue without image";
      const retry = await new Promise<boolean>((resolve) => {
        resume = resolve;
      });
      resume = null;
      if (!retry) return null;
      show("pick", "Capturing…");
      // Let the panel leave the screen before it is captured.
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return null;
  };

  const pick = () => {
    if (mode === "permission") return resume?.(true);
    if (mode === "pick") return cancelPick();
    if (mode === "sending") return;
    if (active) dismiss();
    void destination.refresh();
    keepPicking();
  };

  /** Each attachment starts the next pick; Esc or Done opens the draft to send. */
  const keepPicking = () => {
    show("pick", "Select elements");
    if (annotations.length > 0) {
      ui.toggle.hidden = false;
      ui.toggle.title = "Review and send (Esc)";
      ui.toggleText.textContent = `Done · ${annotations.length} attached`;
    }
    startPick({
      capture,
      finish: (annotation) => {
        resume?.(false);
        if (annotation === null) return showDraft();
        annotations = [...annotations, annotation];
        void save().then((reply) => {
          unsaved = isFailure(reply) ? reply.error : null;
          if (unsaved !== null && mode === "draft") ui.feedback.textContent = unsaved;
        });
        keepPicking();
      },
    });
  };

  const follow = async (pending: PendingRequest) => {
    const reply = await ask("status", { pending });
    if (active !== pending || mode !== "status") return;
    if (isFailure(reply)) {
      ui.feedback.textContent = reply.error;
      ui.send.hidden = false;
      ui.send.textContent = "Check again";
      return;
    }
    const { status, link } = reply;
    if (ACTIVE.has(status)) sawActive = true;
    const settling =
      FINISHED.has(status) && !sawActive && Date.now() - activeSince < START_GRACE_MS;
    if (FINISHED.has(status) && !settling) {
      dismiss();
      // With another draft waiting, its dialog is already back on screen.
      if (modeIs("idle")) {
        show("idle", "Edit complete");
        timer = setTimeout(showDraft, 3_500);
      }
      return;
    }
    show("status", status === "waiting" ? "T3 Code needs your input" : `T3 Code · ${status}`);
    ui.link.href = link;
    ui.link.hidden = false;
    ui.feedback.textContent =
      ACTIVE.has(status) || settling
        ? "Edits appear here as files change."
        : "Check the thread in T3 Code.";
    if (status === "unknown") return;
    timer = setTimeout(() => void follow(pending), STATUS_INTERVAL_MS);
  };

  const showStatus = (pending: PendingRequest) => {
    active = pending;
    activeSince = Date.now();
    sawActive = false;
    show("status", "T3 Code · sent");
    void follow(pending);
  };

  const submit = async () => {
    if (mode !== "draft") return;
    const comment = ui.input.value.trim();
    show("sending", "Sending to T3 Code…");
    const fingerprint = await destination.current();
    if (!modeIs("sending")) return;
    if (fingerprint === null) return showDraft();
    const key = JSON.stringify([fingerprint, comment, annotations.map(({ id }) => id)]);
    const requestId = attempt?.key === key ? attempt.requestId : newRequestId();
    attempt = { key, requestId };
    const reply = await ask("send", { requestId, comment, annotations, fingerprint });
    if (isFailure(reply)) {
      showDraft();
      ui.feedback.textContent = reply.error;
      ui.send.textContent = "Retry";
      void destination.refresh();
      return;
    }
    ui.input.value = "";
    attempt = null;
    annotations = [];
    if (modeIs("sending")) showStatus(reply.pending);
  };

  const onUserClick = (button: HTMLButtonElement, action: () => void) => {
    button.addEventListener("click", (event) => {
      if (event.isTrusted) action();
    });
  };
  onUserClick(ui.toggle, () => {
    if (mode === "pick") cancelPick();
    else if (annotations.length > 0) showDraft();
    else pick();
  });
  onUserClick(ui.add, pick);
  onUserClick(ui.close, dismiss);
  onUserClick(ui.minimise, dismiss);
  onUserClick(ui.send, () => {
    if (mode === "permission") resume?.(false);
    else if (mode === "status" && active) showStatus(active);
    else void submit();
  });

  const onKeyDown = (event: KeyboardEvent): boolean => {
    if (!extensionConnected() || !event.isTrusted || event.isComposing) return false;
    if (isShortcut(event)) pick();
    else if (mode === "pick" || mode === "idle" || mode === "sending") return false;
    else if (event.key === "Escape") dismiss();
    else if (
      mode === "draft" &&
      event.key === "Enter" &&
      !event.shiftKey &&
      ui.root.activeElement === ui.input
    ) {
      void submit();
    } else return false;
    event.preventDefault();
    return true;
  };
  for (const type of ["keydown", "keypress", "keyup"] as const) {
    window.addEventListener(
      type,
      (event) => {
        const handled = type === "keydown" && onKeyDown(event);
        // What is typed in the dialog is not the page's business.
        if (handled || event.target === ui.host) event.stopImmediatePropagation();
      },
      true,
    );
  }

  if (active) showStatus(active);
  else {
    if (annotations.length > 0) void destination.refresh();
    showDraft();
  }

  return (notice: PageNotice): boolean => {
    if (notice.op === "annotate") pick();
    if (notice.op === "environments" && mode === "draft") void destination.refresh();
    if (notice.op !== "granted" || mode !== "permission") return false;
    resume?.(true);
    return true;
  };
};
