import { isLoopbackHost } from "@t3tools/shared/preview";

export const isLocalHostname = (hostname: string): boolean =>
  isLoopbackHost(hostname) || hostname.endsWith(".localhost");

/** The page's URL when Chrome lets an extension annotate it. */
export const annotatablePage = (address: string | undefined): URL | null => {
  const url = URL.parse(address ?? "");
  return url !== null && (url.protocol === "http:" || url.protocol === "https:") ? url : null;
};

/** Chrome match patterns name a host, not a port. */
const sitePattern = (url: URL): string => `${url.protocol}//${url.hostname}/*`;

/**
 * Localhost is granted at install; Chrome asks the user about any other site. Call it before
 * awaiting anything: Chrome only shows the prompt during the key press or click that led here.
 */
export const requestSite = (url: URL): Promise<boolean> =>
  isLocalHostname(url.hostname)
    ? Promise.resolve(true)
    : chrome.permissions.request({ origins: [sitePattern(url)] });

const SECRET_PARAMETER = /token|secret|pass|auth|session|key|code|credential|signature/i;
const SECRET_HASH = /token|secret|pass|auth|credential|signature/i;

/** The page's address without credentials, for an agent to read. */
export const withoutSecrets = (address: string): string => {
  const url = new URL(address);
  url.username = "";
  url.password = "";
  for (const name of new Set(url.searchParams.keys())) {
    if (SECRET_PARAMETER.test(name)) url.searchParams.delete(name);
  }
  if (SECRET_HASH.test(url.hash)) url.hash = "";
  return url.href;
};
