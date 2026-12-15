import { ask, isFailure, notifyPage } from "../shared/messages.ts";
import { annotatablePage, requestSite } from "../shared/pageAddress.ts";
import { findElement } from "../shared/findElement.ts";

const annotate = findElement<HTMLButtonElement>("annotate");
const shortcut = findElement("shortcut");
const status = findElement("status");
const connections = findElement<HTMLButtonElement>("connections");

const showStatus = (text: string) => {
  status.textContent = text;
  status.hidden = false;
};

const openConnections = () => {
  void chrome.runtime.openOptionsPage();
  window.close();
};

const startAnnotating = async (tabId: number, page: URL) => {
  if (!(await requestSite(page))) return showStatus("Chrome needs access to this site first.");
  const reply = await ask("annotate", { tabId });
  if (isFailure(reply)) showStatus(reply.error);
  else window.close();
};

const open = async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const page = annotatablePage(tab?.url);
  const tabId = tab?.id;
  // Opening this popup grants activeTab, so a blocked screenshot can retry now.
  if (tabId !== undefined && page !== null) {
    if (await notifyPage(tabId, "granted").catch(() => false)) return window.close();
    annotate.addEventListener("click", () => void startAnnotating(tabId, page));
  } else {
    annotate.disabled = true;
    showStatus("Open a web app to annotate it.");
  }
  const commands = await chrome.commands.getAll();
  shortcut.textContent = commands.find(({ name }) => name === "annotate")?.shortcut ?? "";
  connections.addEventListener("click", openConnections);
  const reply = await ask("environments", {});
  const paired = isFailure(reply) ? [] : reply.environments;
  connections.textContent =
    paired.length === 0
      ? "Pair T3 Code…"
      : `Connected to ${paired.map(({ label }) => label).join(", ")}`;
};

void open();
