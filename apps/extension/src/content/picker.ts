import type { PreviewAnnotationPayload, PreviewAnnotationRect } from "@t3tools/contracts";
import {
  ANNOTATION_CAPTURED_CHANNEL,
  CANCEL_PICK_CHANNEL,
  ELEMENT_PICKED_CHANNEL,
  START_PICK_CHANNEL,
} from "#t3code/GuestProtocol";
import "#t3code/PickPreload";

import type { CaptureArea } from "../shared/messages.ts";
import { withoutSecrets } from "../shared/pageAddress.ts";
import { pickerHost } from "./electron.ts";

type Screenshot = PreviewAnnotationPayload["screenshot"];

interface Pick {
  readonly capture: (area: CaptureArea) => Promise<Screenshot>;
  /** Null when the user cancelled. */
  readonly finish: (annotation: PreviewAnnotationPayload | null) => void;
}

let current: Pick | null = null;

const withoutFieldValues = (html: string) => html.replace(/\svalue=(?:"[^"]*"|'[^']*')/gi, "");

/** T3 Code's preview shows the user's own app; Chrome also holds their sign-ins. */
const withoutPageSecrets = (annotation: PreviewAnnotationPayload): PreviewAnnotationPayload => ({
  ...annotation,
  pageUrl: withoutSecrets(annotation.pageUrl),
  elements: annotation.elements.map((target) => ({
    ...target,
    element: {
      ...target.element,
      pageUrl: withoutSecrets(target.element.pageUrl),
      htmlPreview: withoutFieldValues(target.element.htmlPreview),
    },
  })),
});

const paint = () =>
  new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  });

pickerHost.on(
  ELEMENT_PICKED_CHANNEL,
  (
    _event,
    annotation: PreviewAnnotationPayload | null,
    rect: PreviewAnnotationRect | null,
    _submission: unknown,
    devicePixelRatio: number,
  ) => {
    const pick = current;
    if (pick === null) return;
    if (annotation === null) {
      current = null;
      return pick.finish(null);
    }
    void (async () => {
      // The picker just hid its toolbar; the marks stay in the picture.
      await paint();
      const screenshot = await pick.capture({ rect, devicePixelRatio });
      if (current !== pick) return;
      current = null;
      pickerHost.send(ANNOTATION_CAPTURED_CHANNEL);
      pick.finish({ ...withoutPageSecrets(annotation), screenshot });
    })();
  },
);

export const startPick = (pick: Pick): void => {
  current = pick;
  // Its Attach adds to our draft; our dialog does the sending.
  pickerHost.send(START_PICK_CHANNEL, undefined, false);
};

export const cancelPick = (): void => {
  const pick = current;
  current = null;
  pickerHost.send(CANCEL_PICK_CHANNEL);
  pick?.finish(null);
};
