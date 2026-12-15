// Adapted from T3 Code: apps/web/src/lib/composerContextRecords.ts and elementContext.ts.
import {
  COMPOSER_CONTEXT_ELEMENT_STYLES_MAX_CHARS,
  COMPOSER_CONTEXT_PAGE_TITLE_MAX_CHARS,
  COMPOSER_CONTEXT_PAGE_URL_MAX_CHARS,
  COMPOSER_CONTEXT_PREVIEW_COMMENT_MAX_CHARS,
  COMPOSER_CONTEXT_PREVIEW_ELEMENTS_MAX,
  COMPOSER_CONTEXT_PREVIEW_STYLE_CHANGES_MAX,
  COMPOSER_CONTEXT_SHORT_STRING_MAX_CHARS,
  COMPOSER_CONTEXT_TAG_NAME_MAX_CHARS,
  type ChatImageAttachment,
  type ImageContextRecord,
  type PickedElementPayload,
  type PreviewAnnotationContextRecord,
  type PreviewAnnotationPayload,
} from "@t3tools/contracts";
import { splitsSurrogatePair } from "@t3tools/shared/assistantCitations";
import {
  formatComposerContextReference,
  sanitizeComposerContextLabel,
  toKindScopedComposerContextId,
} from "@t3tools/shared/composerContextReferences";

const PREVIEW_LABEL_MAX_CHARS = 48;
const ELEMENT_HTML_MAX_CHARS = 4_000;
const ELEMENT_STYLES_MAX_CHARS = 4_000;

function truncateString(value: string, limit: number): string {
  if (value.length <= limit) return value;
  const cut = limit - 1;
  return `${value.slice(0, splitsSurrogatePair(value, cut) ? cut - 1 : cut)}…`;
}

const shortString = (value: string | null | undefined) => {
  const trimmed = value?.trim();
  return trimmed ? truncateString(trimmed, COMPOSER_CONTEXT_SHORT_STRING_MAX_CHARS) : null;
};
const pageUrl = (value: string) => truncateString(value, COMPOSER_CONTEXT_PAGE_URL_MAX_CHARS);
const pageTitle = (value: string | null) =>
  value === null ? null : truncateString(value, COMPOSER_CONTEXT_PAGE_TITLE_MAX_CHARS);
const position = (value: number | null) =>
  value !== null && Number.isSafeInteger(value) && value >= 0 ? value : null;
const text = (value: string) => value.replace(/\r\n/g, "\n").replace(/^\n+|\n+$/g, "");

function elementDetails(raw: PickedElementPayload) {
  const url = raw.pageUrl.trim();
  const tagName = raw.tagName.trim().toLowerCase();
  if (url.length === 0 || tagName.length === 0) return null;
  const frame = raw.source ?? raw.stack[0] ?? null;
  return {
    pageUrl: pageUrl(url),
    pageTitle: pageTitle(raw.pageTitle?.trim() ?? null),
    tagName: truncateString(tagName, COMPOSER_CONTEXT_TAG_NAME_MAX_CHARS),
    selector: shortString(raw.selector),
    htmlPreview: truncateString(text(raw.htmlPreview), ELEMENT_HTML_MAX_CHARS),
    componentName: shortString(raw.componentName),
    source: frame && {
      functionName: shortString(frame.functionName),
      fileName: shortString(frame.fileName),
      lineNumber: position(frame.lineNumber),
      columnNumber: position(frame.columnNumber),
    },
    styles: truncateString(text(raw.styles), ELEMENT_STYLES_MAX_CHARS),
  };
}

function contextLabel(annotation: PreviewAnnotationPayload): string {
  const comment = annotation.comment.trim().replace(/\s+/g, " ");
  return comment
    ? truncateString(comment, PREVIEW_LABEL_MAX_CHARS)
    : annotation.pageTitle?.trim() || "Preview annotation";
}

function targetSummary(annotation: PreviewAnnotationPayload): string {
  const parts: string[] = [];
  const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;
  if (annotation.elements.length > 0)
    parts.push(plural(annotation.elements.length, "selected element"));
  if (annotation.regions.length > 0) parts.push(plural(annotation.regions.length, "marked region"));
  if (annotation.strokes.length > 0) parts.push(plural(annotation.strokes.length, "drawing"));
  return parts.join(", ");
}

function annotationRecord(
  annotation: PreviewAnnotationPayload,
  screenshot: ChatImageAttachment | undefined,
): PreviewAnnotationContextRecord {
  const targets = annotation.elements
    .flatMap((target) => {
      const element = elementDetails(target.element);
      return element ? [{ id: target.id, element }] : [];
    })
    .slice(0, COMPOSER_CONTEXT_PREVIEW_ELEMENTS_MAX);
  const styleChanges = annotation.styleChanges.slice(0, COMPOSER_CONTEXT_PREVIEW_STYLE_CHANGES_MAX);
  return {
    version: 1,
    kind: "preview-annotation",
    contextId: toKindScopedComposerContextId("preview-annotation", annotation.id),
    label: sanitizeComposerContextLabel(contextLabel(annotation), "preview-annotation"),
    annotationId: annotation.id,
    pageUrl: pageUrl(annotation.pageUrl),
    pageTitle: pageTitle(annotation.pageTitle),
    comment: truncateString(annotation.comment.trim(), COMPOSER_CONTEXT_PREVIEW_COMMENT_MAX_CHARS),
    targetSummary: targetSummary(annotation),
    styleChanges: styleChanges.map((change) =>
      truncateString(
        `${change.property}: ${change.previousValue || "(unset)"} → ${change.value}`,
        COMPOSER_CONTEXT_SHORT_STRING_MAX_CHARS,
      ),
    ),
    ...(targets.length > 0
      ? {
          elements: targets.map((target) => target.element),
          elementIds: targets.map((target) => target.id),
        }
      : {}),
    styleChangeDetails: styleChanges.map((change) => ({
      targetId: change.targetId,
      property: change.property,
      selector: shortString(change.selector),
      previousValue: truncateString(
        change.previousValue,
        COMPOSER_CONTEXT_ELEMENT_STYLES_MAX_CHARS,
      ),
      value: truncateString(change.value, COMPOSER_CONTEXT_ELEMENT_STYLES_MAX_CHARS),
    })),
    ...(annotation.regions.length > 0 ? { regionCount: annotation.regions.length } : {}),
    ...(annotation.strokes.length > 0 ? { strokeCount: annotation.strokes.length } : {}),
    ...(screenshot === undefined
      ? {}
      : { screenshotContextId: toKindScopedComposerContextId("image", annotation.id) }),
  };
}

const imageRecord = (annotationId: string, image: ChatImageAttachment): ImageContextRecord => ({
  version: 1,
  kind: "image",
  contextId: toKindScopedComposerContextId("image", annotationId),
  label: sanitizeComposerContextLabel(image.name, "image"),
  attachmentId: image.id,
  name: image.name,
  mimeType: image.mimeType,
  sizeBytes: image.sizeBytes,
});

/** T3 Code matches a screenshot to its annotation by this name where a message has no context. */
export const screenshotName = (annotationId: string) => `preview-annotation-${annotationId}.png`;

export interface AnnotationWithScreenshot {
  readonly annotation: PreviewAnnotationPayload;
  readonly screenshot: ChatImageAttachment | undefined;
}

/** The message T3 Code's own composer would send for these annotations. */
export function annotationMessage(comment: string, items: ReadonlyArray<AnnotationWithScreenshot>) {
  const annotations = items.map((item) => annotationRecord(item.annotation, item.screenshot));
  const images = items.flatMap(({ annotation, screenshot }) =>
    screenshot === undefined ? [] : [imageRecord(annotation.id, screenshot)],
  );
  return {
    text: [comment.trim(), ...annotations.map(formatComposerContextReference)]
      .filter((part) => part.length > 0)
      .join(" "),
    context: { version: 1 as const, records: [...annotations, ...images] },
    attachments: items.flatMap(({ screenshot }) => screenshot ?? []),
  };
}

export function messageTitle(comment: string, annotation: PreviewAnnotationPayload): string {
  return truncateString(comment.trim().split("\n")[0] || contextLabel(annotation), 80);
}
