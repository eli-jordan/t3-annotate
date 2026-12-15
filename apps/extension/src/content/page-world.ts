import { installPageWorld } from "#t3code/PageWorld";

import { CONTEXT_REPLY, CONTEXT_REQUEST } from "../shared/pageWorldEvents.ts";
import { withReactSource } from "./reactSource.ts";

declare global {
  interface Window {
    t3AnnotatePageWorld?: true;
  }
}

// Runs in the page's own JavaScript, where React's fibers are reachable.
if (!window.t3AnnotatePageWorld) {
  window.t3AnnotatePageWorld = true;
  const pageWorld = installPageWorld({});
  window.addEventListener(
    CONTEXT_REQUEST,
    (event) => {
      const id = (event as CustomEvent<string>).detail;
      const element = event.composedPath()[0];
      event.stopImmediatePropagation();
      const reply = (context?: unknown) =>
        window.dispatchEvent(
          new CustomEvent(CONTEXT_REPLY, { detail: JSON.stringify({ id, context }) }),
        );
      if (!(element instanceof Element)) return reply();
      pageWorld.elementContext(element).then(
        (context) => reply(withReactSource(context, element)),
        () => reply(),
      );
    },
    true,
  );
}
