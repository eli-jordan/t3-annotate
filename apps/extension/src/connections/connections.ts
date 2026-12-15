import { readPairingAppLink, resolveRemotePairingTarget } from "@t3tools/shared/remote";

import type { EnvironmentSummary } from "../shared/Environment.ts";
import { findElement } from "../shared/findElement.ts";
import { ask, isFailure } from "../shared/messages.ts";
import { requestSite } from "../shared/pageAddress.ts";

const list = findElement("environments");
const none = findElement("none");
const form = findElement<HTMLFormElement>("pair");
const input = findElement<HTMLInputElement>("pairing-url");
const submit = findElement<HTMLButtonElement>("submit");
const status = findElement("status");

const environmentRow = ({ environmentId, label, host }: EnvironmentSummary) => {
  const row = document.createElement("li");
  const name = document.createElement("div");
  const address = document.createElement("div");
  address.className = "muted";
  address.textContent = host;
  name.append(label, address);
  const remove = document.createElement("button");
  remove.textContent = "Remove";
  remove.setAttribute("aria-label", `Remove ${label}`);
  remove.addEventListener("click", () => {
    remove.disabled = true;
    void ask("remove", { environmentId }).then(load);
  });
  row.append(name, remove);
  return row;
};

const load = async () => {
  const reply = await ask("environments", {});
  if (isFailure(reply)) return void (status.textContent = reply.error);
  list.replaceChildren(...reply.environments.map(environmentRow));
  none.hidden = reply.environments.length > 0;
};

const pairingServer = (pairingUrl: string): URL | null => {
  try {
    return new URL(
      resolveRemotePairingTarget({ pairingUrl: readPairingAppLink(pairingUrl) ?? pairingUrl })
        .httpBaseUrl,
    );
  } catch {
    return null;
  }
};

const pair = async (pairingUrl: string) => {
  const server = pairingServer(pairingUrl);
  // An unreadable link goes to the service worker too, which explains what a pairing link is.
  if (server !== null && !(await requestSite(server))) {
    status.textContent = `Chrome needs access to ${server.host} to reach that T3 Code.`;
    return;
  }
  const reply = await ask("pair", { pairingUrl });
  if (isFailure(reply)) return void (status.textContent = reply.error);
  input.value = "";
  status.textContent = `Paired with ${reply.environment.label}. Open your app and press Ctrl+Shift+K.`;
  await load();
};

form.addEventListener("submit", (event) => {
  event.preventDefault();
  submit.disabled = true;
  status.textContent = "Pairing…";
  void pair(input.value.trim()).finally(() => {
    submit.disabled = false;
  });
});

void load();
