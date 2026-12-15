import type { PreviewAnnotationPayload } from "@t3tools/contracts";

import type { CaptureArea } from "../shared/messages.ts";

const readDataUrl = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => resolve(reader.result as string));
    reader.addEventListener("error", () => reject(reader.error));
    reader.readAsDataURL(blob);
  });

/**
 * The marked part of the tab, cropped the way T3 Code crops its own captures. Null when the tab is
 * not the one on screen or the mark is out of view; throws when Chrome has not granted access.
 */
export const captureScreenshot = async (
  tab: chrome.tabs.Tab,
  { rect, devicePixelRatio: scale }: CaptureArea,
): Promise<PreviewAnnotationPayload["screenshot"]> => {
  // captureVisibleTab takes a window, so make sure it never returns another tab's pixels.
  const isOnScreen = async () => {
    const [active] = await chrome.tabs.query({ windowId: tab.windowId, active: true });
    return active?.id === tab.id;
  };
  if (rect === null || !(await isOnScreen())) return null;
  const png = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
  if (!(await isOnScreen())) return null;
  const bitmap = await createImageBitmap(await (await fetch(png)).blob());
  try {
    const x = Math.max(0, Math.floor(rect.x * scale));
    const y = Math.max(0, Math.floor(rect.y * scale));
    const width = Math.min(bitmap.width, Math.ceil((rect.x + rect.width) * scale)) - x;
    const height = Math.min(bitmap.height, Math.ceil((rect.y + rect.height) * scale)) - y;
    if (width <= 0 || height <= 0) return null;
    const canvas = new OffscreenCanvas(width, height);
    canvas.getContext("2d")?.drawImage(bitmap, x, y, width, height, 0, 0, width, height);
    return {
      dataUrl: await readDataUrl(await canvas.convertToBlob({ type: "image/png" })),
      width,
      height,
      cropRect: rect,
    };
  } finally {
    bitmap.close();
  }
};
