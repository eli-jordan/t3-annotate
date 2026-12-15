import { previewAnnotationStyles } from "#t3code/AnnotationStyles";

import panelStyles from "./panel.css?raw";

const TAG = "t3-annotate-panel";
// T3 Code's picker never selects an element that carries this.
const PICKER_IGNORES = "data-t3code-annotation-ui";

const MARKUP = `
  <button id="toggle" title="Annotate (Ctrl+Shift+K)">
    <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M8 2H2v6m10-6h6v6M2 12v6h6M8 8l10 4-4 1.5L12 18Z"/></svg><span>Annotate</span>
  </button>
  <section hidden>
    <header><span id="heading"></span><button id="minimise" aria-label="Minimise" title="Minimise (Esc). Your draft is kept."><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M3.5 8h9"/></svg></button><button id="close" aria-label="Close">✕</button></header>
    <div id="items"></div>
    <textarea placeholder="Add instructions…" aria-label="Add instructions"></textarea>
    <div id="destination">
      <label><span>Environment</span><select id="environment" aria-label="T3 environment"></select></label>
      <label><span>Project</span><select id="project" aria-label="T3 project"></select></label>
      <label><span>Thread</span><select id="thread" aria-label="T3 thread"></select></label>
      <p id="problem"></p>
      <div id="command" hidden><code></code><button id="copy">Copy</button></div>
      <button id="retry" hidden>Retry</button>
    </div>
    <div id="feedback" role="status"></div>
    <footer>
      <button id="add" title="Annotate (Ctrl+Shift+K)">＋ Annotate</button>
      <a target="_blank" rel="noreferrer" hidden>Open in T3 Code ↗</a>
      <button id="send" title="Send to T3 Code (Enter)">Send to T3</button>
    </footer>
  </section>`;

const stylesheet = (css: string): CSSStyleSheet => {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(css);
  return sheet;
};

/** Removes the UI that an extension reload left behind, which no longer responds. */
const removeStale = () => {
  for (const stale of document.querySelectorAll(`${TAG}, [${PICKER_IGNORES}]`)) stale.remove();
  document.documentElement.removeAttribute("data-t3code-annotation-tool");
};

/** The Annotate button and the draft dialog, in a closed shadow root. */
export const createPanelHost = () => {
  removeStale();
  const host = document.createElement(TAG);
  host.popover = "manual";
  host.setAttribute("role", "region");
  host.setAttribute(PICKER_IGNORES, "");
  const root = host.attachShadow({ mode: "closed" });
  root.adoptedStyleSheets = [stylesheet(previewAnnotationStyles), stylesheet(panelStyles)];
  root.innerHTML = MARKUP;
  const find = <E extends HTMLElement>(selector: string): E => {
    const element = root.querySelector<E>(selector);
    if (!element) throw new Error(`The panel has no ${selector}.`);
    return element;
  };
  document.documentElement.append(host);
  host.showPopover();
  return {
    host,
    root,
    toggle: find<HTMLButtonElement>("#toggle"),
    toggleText: find("#toggle span"),
    panel: find("section"),
    heading: find("#heading"),
    minimise: find<HTMLButtonElement>("#minimise"),
    close: find<HTMLButtonElement>("#close"),
    items: find("#items"),
    input: find<HTMLTextAreaElement>("textarea"),
    destination: find("#destination"),
    environment: find<HTMLSelectElement>("#environment"),
    project: find<HTMLSelectElement>("#project"),
    thread: find<HTMLSelectElement>("#thread"),
    problem: find("#problem"),
    command: find("#command"),
    commandText: find("#command code"),
    copy: find<HTMLButtonElement>("#copy"),
    retry: find<HTMLButtonElement>("#retry"),
    feedback: find("#feedback"),
    add: find<HTMLButtonElement>("#add"),
    link: find<HTMLAnchorElement>("a"),
    send: find<HTMLButtonElement>("#send"),
  };
};
export type PanelHost = ReturnType<typeof createPanelHost>;
