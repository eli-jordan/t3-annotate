import type { installPageWorld } from "#t3code/PageWorld";

import { CONTEXT_REPLY, CONTEXT_REQUEST } from "../shared/pageWorldEvents.ts";

type PageWorld = ReturnType<typeof installPageWorld>;
type ElementContext = Awaited<ReturnType<PageWorld["elementContext"]>>;

const REPLY_TIMEOUT_MS = 5_000;

let requests = 0;

/** Replaces T3 Code's file of the same name, which reaches the page through Electron. */
export const pageWorld: PageWorld = {
  elementContext: (element) =>
    new Promise<ElementContext>((resolve, reject) => {
      const id = String((requests += 1));
      const done = new AbortController();
      const timer = setTimeout(() => {
        done.abort();
        reject(new Error("The page did not describe the element."));
      }, REPLY_TIMEOUT_MS);
      window.addEventListener(
        CONTEXT_REPLY,
        (event) => {
          const reply = JSON.parse((event as CustomEvent<string>).detail) as {
            id: string;
            context?: ElementContext;
          };
          if (reply.id !== id) return;
          done.abort();
          clearTimeout(timer);
          if (reply.context) resolve(reply.context);
          else reject(new Error("The page could not describe the element."));
        },
        { signal: done.signal },
      );
      // The event's target names the element to the other world.
      element.dispatchEvent(
        new CustomEvent(CONTEXT_REQUEST, { bubbles: true, composed: true, detail: id }),
      );
    }),
};
