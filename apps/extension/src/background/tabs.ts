import { notifyPage } from "../shared/messages.ts";
import { annotatablePage, requestSite } from "../shared/pageAddress.ts";

const injecting = new Map<number, Promise<void>>();

const inject = async (tabId: number): Promise<void> => {
  const target = { tabId };
  const [page] = await chrome.scripting.executeScript({
    target,
    func: () => "t3AnnotateLoaded" in globalThis,
  });
  if (page?.result) return;
  // The page's world first: the content script asks it for React component names.
  await chrome.scripting.executeScript({ target, files: ["page-world.js"], world: "MAIN" });
  await chrome.scripting.executeScript({ target, files: ["content.js"] });
};

export const ensurePicker = (tabId: number): Promise<void> => {
  const running = injecting.get(tabId) ?? inject(tabId).finally(() => injecting.delete(tabId));
  injecting.set(tabId, running);
  return running;
};

export const annotate = async (tabId: number): Promise<void> => {
  await ensurePicker(tabId);
  await notifyPage(tabId, "annotate");
};

export const annotateFromShortcut = async (tab: chrome.tabs.Tab | undefined): Promise<void> => {
  const page = annotatablePage(tab?.url);
  if (tab?.id === undefined || page === null) return;
  if (await requestSite(page)) await annotate(tab.id);
};
