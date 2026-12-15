interface ReactComponent {
  readonly displayName?: string;
  readonly name?: string;
  readonly render?: { readonly name?: string };
}

export interface ReactFiber {
  readonly type?: ReactComponent | string | null;
  readonly return?: ReactFiber | null;
  readonly _debugOwner?: { readonly type?: ReactComponent | string | null } | null;
  readonly _debugStack?: { readonly stack?: string } | null;
}

interface SourceFrame {
  readonly functionName: string | null;
  readonly fileName: string | null;
  readonly lineNumber: number | null;
  readonly columnNumber: number | null;
}

interface SourceContext {
  readonly componentName: string | null;
  readonly stack: ReadonlyArray<SourceFrame>;
}

const MAX_FRAMES = 6;
const MAX_FIBERS = 200;
const FRAME_URL =
  /(?:https?:\/\/[^/\s)]+|webpack-internal:\/\/\/(?:\([^)]*\)\/)?\.)(\/[^\s?)]+?\.[cm]?[jt]sx?)(?:\?[^\s:)]*)?:\d+/;

function componentName(type: ReactFiber["type"]): string | null {
  if (!type || typeof type === "string") return null;
  return type.displayName || type.name || type.render?.name || null;
}

/** The first frame in the app's own source, skipping React, dependencies and built bundles. */
function appFile(stack: string): string | null {
  for (const line of stack.split("\n")) {
    const file = FRAME_URL.exec(line)?.[1];
    if (!file || /\/node_modules\/|\/\.vite\//.test(file)) continue;
    if (/\.(?:jsx|[cm]?tsx?)$/.test(file) || file.includes("/src/")) return file;
  }
  return null;
}

/**
 * React 19 development builds record where each element was created. Line numbers are left out:
 * they belong to the code the dev server sent, not to the file on disk.
 */
export function readReactSource(start: ReactFiber | null | undefined): SourceContext {
  const stack: Array<SourceFrame> = [];
  let name: string | null = null;
  let fiber = start;
  for (let seen = 0; fiber && seen < MAX_FIBERS && stack.length < MAX_FRAMES; seen++) {
    name ??= componentName(fiber.type);
    const trace = fiber._debugStack?.stack;
    const fileName = typeof trace === "string" ? appFile(trace) : null;
    const functionName = componentName(fiber._debugOwner?.type);
    if (
      fileName &&
      !stack.some((frame) => frame.fileName === fileName && frame.functionName === functionName)
    ) {
      stack.push({ functionName, fileName, lineNumber: null, columnNumber: null });
    }
    fiber = fiber.return;
  }
  return { componentName: name, stack };
}

export function reactFiber(element: Element): ReactFiber | null {
  const key = Object.keys(element).find((name) => name.startsWith("__reactFiber$"));
  return key ? (element as unknown as Record<string, ReactFiber>)[key]! : null;
}

/** Fills in what T3 Code's lookup misses when it loads after React, as an extension's does. */
export function withReactSource<Context extends SourceContext>(
  context: Context,
  element: Element,
): Context {
  const named = context.stack.some((frame) => frame.fileName);
  if (named && context.componentName) return context;
  const found = readReactSource(reactFiber(element));
  return {
    ...context,
    componentName: context.componentName ?? found.componentName,
    stack: named || found.stack.length === 0 ? context.stack : found.stack,
  };
}
