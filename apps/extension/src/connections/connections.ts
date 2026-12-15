import { readPairingAppLink, resolveRemotePairingTarget } from "@t3tools/shared/remote";

import type { EnvironmentSummary } from "../shared/Environment.ts";
import { findElement } from "../shared/findElement.ts";
import { ask, isFailure } from "../shared/messages.ts";
import { requestSite } from "../shared/pageAddress.ts";

const list = findElement("environments");
const none = findElement("none");
const form = findElement<HTMLFormElement>("pair");
const input = findElement<HTMLInputElement>("pairing-url");
const codeAddress = findElement("code-address");
const address = findElement<HTMLInputElement>("address");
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

const isCode = (value: string) => value !== "" && !value.includes(":");

/** T3 Code shows a bare code, not a link, while it only listens on its own machine. */
const linkForCode = (pairingCode: string): string => {
  try {
    const target = resolveRemotePairingTarget({ host: address.value, pairingCode });
    return new URL(`/pair#token=${encodeURIComponent(target.credential)}`, target.httpBaseUrl).href;
  } catch {
    return pairingCode;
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
  codeAddress.hidden = true;
  status.textContent = `Paired with ${reply.environment.label}. Open your app and press Ctrl+Shift+K.`;
  await load();
};

input.addEventListener("input", () => {
  codeAddress.hidden = !isCode(input.value.trim());
});

form.addEventListener("submit", (event) => {
  event.preventDefault();
  submit.disabled = true;
  status.textContent = "Pairing…";
  const value = input.value.trim();
  void pair(isCode(value) ? linkForCode(value) : value).finally(() => {
    submit.disabled = false;
  });
});

void load();
