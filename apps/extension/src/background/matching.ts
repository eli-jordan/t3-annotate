import type { BridgeLocalServer } from "@t3-annotate/protocol/bridge";

import type { ProjectChoice } from "../shared/messages.ts";
import type { ProjectView, ShellView, ThreadView } from "./Shell.ts";

export interface Checkout extends ProjectChoice {
  readonly project: ProjectView;
  /** Null for the project's own folder. */
  readonly worktreePath: string | null;
}

export interface SavedChoice {
  readonly project: string | null;
  readonly threads: Readonly<Record<string, string>>;
}

export interface Match {
  readonly checkouts: ReadonlyArray<Checkout>;
  readonly automaticProject: string | null;
  readonly selected: Checkout | null;
  readonly threads: ReadonlyArray<ThreadView>;
  readonly automaticThread: string | null;
  readonly problem: string | null;
}

/** Windows paths compare without case and with either separator. */
export const normalizePath = (path: string): string => {
  const slashed = path.replaceAll("\\", "/").replace(/(?<=.)\/+$/, "");
  return /^(?:[a-z]:|\/\/)/i.test(slashed) ? slashed.toLowerCase() : slashed;
};

const samePath = (left: string, right: string) => normalizePath(left) === normalizePath(right);

const STATUS_PRIORITY = new Map([
  ["running", 0],
  ["preparing", 1],
  ["starting", 1],
  ["queued", 1],
  ["waiting", 1],
  ["idle", 2],
  ["completed", 2],
]);
const priority = ({ status }: ThreadView) => STATUS_PRIORITY.get(status) ?? 3;

const isOpen = (thread: ThreadView, now: number): boolean =>
  !thread.deletedAt &&
  thread.settledOverride !== "settled" &&
  !(thread.snoozedUntil && Date.parse(thread.snoozedUntil) > now) &&
  !thread.delegatedFrom &&
  thread.lineage.relationshipToParent !== "subagent" &&
  thread.lineage.sideChat !== true &&
  thread.lineage.workflowStep !== true;

const inCheckout = (thread: ThreadView, { project, worktreePath }: Checkout): boolean =>
  thread.projectId === project.id &&
  samePath(thread.worktreePath ?? project.workspaceRoot, worktreePath ?? project.workspaceRoot);

const listCheckouts = (projects: ReadonlyArray<ProjectView>, server: BridgeLocalServer | null) => {
  const folder = server?.workingDirectory ?? null;
  const repository = server?.repository ?? null;
  const ranks: [Array<string>, Array<string>, Array<string>] = [[], [], []];
  const checkouts = projects.flatMap((project): ReadonlyArray<Checkout> => {
    const { id, title, workspaceRoot } = project;
    const isFolder = folder !== null && samePath(workspaceRoot, folder);
    const isRoot = repository !== null && samePath(workspaceRoot, repository.worktreeRoot);
    if (isFolder) ranks[0].push(id);
    else if (isRoot) ranks[1].push(id);
    const own: Checkout = {
      key: id,
      title,
      path: workspaceRoot,
      branch: isFolder || isRoot ? (repository?.branch ?? null) : null,
      project,
      worktreePath: null,
    };
    if (repository === null || isRoot || !samePath(workspaceRoot, repository.mainCheckout)) {
      return [own];
    }
    const { worktreeRoot, branch } = repository;
    const key = `${id} ${normalizePath(worktreeRoot)}`;
    ranks[2].push(key);
    return [{ key, title, path: worktreeRoot, branch, project, worktreePath: worktreeRoot }, own];
  });
  const best = ranks.find((keys) => keys.length > 0) ?? [];
  return { checkouts, automatic: best.length === 1 ? best[0]! : null };
};

/**
 * Where a request goes: the saved choice, then the thread that started the app, then an open thread
 * in the app's checkout (running first, then most recent), then a new thread.
 */
export const matchDestination = (input: {
  readonly shell: ShellView;
  readonly server: BridgeLocalServer | null;
  readonly saved: SavedChoice;
  readonly now: number;
}): Match => {
  const { shell, server, saved, now } = input;
  const open = shell.threads
    .filter((thread) => isOpen(thread, now))
    .toSorted(
      (left, right) =>
        priority(left) - priority(right) || right.updatedAt.localeCompare(left.updatedAt),
    );
  const { checkouts, automatic } = listCheckouts(
    shell.projects.filter((project) => !project.archivedAt),
    server,
  );
  const starter = open.find((thread) => thread.id === server?.agent?.threadId);
  const starterCheckout =
    starter &&
    (checkouts.find((checkout) => inCheckout(starter, checkout)) ??
      checkouts.find((checkout) => checkout.key === starter.projectId));
  const automaticProject = starterCheckout?.key ?? automatic;

  const selected =
    checkouts.find((checkout) => checkout.key === (saved.project ?? automaticProject)) ?? null;
  if (selected === null) {
    const problem =
      checkouts.length === 0
        ? "This T3 Code has no projects yet. Add one there, then retry."
        : saved.project === null
          ? "Choose the T3 Code project this app belongs to."
          : "The saved project is gone from T3 Code. Choose another.";
    return { checkouts, automaticProject, selected, threads: [], automaticThread: null, problem };
  }

  const threads = open.filter((thread) => thread.projectId === selected.project.id);
  const automaticThread =
    threads.find((thread) => thread === starter) ??
    threads.find((thread) => STATUS_PRIORITY.has(thread.status) && inCheckout(thread, selected));
  const pinned = saved.threads[selected.key];
  const problem =
    pinned === undefined || threads.some((thread) => thread.id === pinned)
      ? null
      : "The saved thread is settled or gone. Choose another thread or Auto.";
  return {
    checkouts,
    automaticProject,
    selected,
    threads,
    automaticThread: automaticThread?.id ?? null,
    problem,
  };
};
