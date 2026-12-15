import { ask, isFailure, type PageNotice } from "../shared/messages.ts";
import { openPanel } from "./panel.ts";

declare global {
  /** Tells the service worker that this tab already has a connected content script. */
  var t3AnnotateLoaded: true | undefined;
}
globalThis.t3AnnotateLoaded = true;

const panel = ask("restore", {}).then((restored) =>
  openPanel(isFailure(restored) ? { annotations: [], pending: null } : restored),
);

chrome.runtime.onMessage.addListener((notice: PageNotice, _sender, reply) => {
  void panel.then((handle) => reply(handle(notice)));
  return true;
});
