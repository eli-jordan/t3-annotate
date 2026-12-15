import {
  ask,
  type DestinationChange,
  type DestinationView,
  isFailure,
  type ProjectChoice,
} from "../shared/messages.ts";
import type { PanelHost } from "./panelHost.ts";

const AUTO = "";
const projectName = ({ title, branch }: ProjectChoice) =>
  branch === null ? title : `${title} · ${branch}`;

/** The draft's Environment, Project and Thread menus. An empty value is Auto. */
export const destinationMenus = (ui: PanelHost) => {
  const { environment, project, thread } = ui;
  let view: DestinationView | null = null;
  let pending: Promise<void> | null = null;

  const render = (next: DestinationView) => {
    view = next;
    environment.replaceChildren(
      ...next.environments.map(({ environmentId, label, host }) => {
        const shared = next.environments.filter((other) => other.label === label).length > 1;
        return new Option(shared ? `${label} (${host})` : label, environmentId);
      }),
    );
    environment.value = next.environmentId ?? "";
    environment.parentElement!.hidden = next.environments.length < 2;

    const automatic = next.projects.find(({ key }) => key === next.automaticProject);
    project.replaceChildren(
      new Option(automatic ? `Auto · ${projectName(automatic)}` : "Choose a project", AUTO),
      ...next.projects.map((choice) => {
        const option = new Option(projectName(choice), choice.key);
        option.title = choice.path;
        return option;
      }),
    );
    if (next.chosenProject !== null && !next.projects.some((p) => p.key === next.chosenProject)) {
      project.append(new Option("Saved project unavailable", next.chosenProject));
    }
    project.value = next.chosenProject ?? AUTO;
    project.parentElement!.hidden = next.projects.length === 0;
    project.title =
      next.projects.find(({ key }) => key === (next.chosenProject ?? next.automaticProject))
        ?.path ?? "";

    const automaticThread = next.threads.find(({ id }) => id === next.automaticThread);
    thread.replaceChildren(
      new Option(`Auto · ${automaticThread?.title || "New thread"}`, AUTO),
      ...next.threads.map(({ id, title }) => new Option(title || "Untitled thread", id)),
    );
    if (next.chosenThread !== null && !next.threads.some(({ id }) => id === next.chosenThread)) {
      thread.append(new Option("Saved thread unavailable", next.chosenThread));
    }
    thread.value = next.chosenThread ?? AUTO;
    thread.title = thread.selectedOptions[0]?.text ?? "";
    thread.parentElement!.hidden = next.chosenProject === null && next.automaticProject === null;

    ui.problem.textContent = next.problem ?? "";
    ui.command.hidden = next.command === null;
    ui.commandText.textContent = next.command ?? "";
    // Choosing from a menu fixes a problem when there is a project menu to choose from.
    ui.retry.hidden = next.problem === null || next.projects.length > 0;
  };

  const load = async (change?: DestinationChange) => {
    for (const control of [environment, project, thread, ui.retry]) control.disabled = true;
    if (view === null) ui.problem.textContent = "Finding the project and thread…";
    const reply = await ask("destination", change === undefined ? {} : { change });
    for (const control of [environment, project, thread, ui.retry]) control.disabled = false;
    if (isFailure(reply)) {
      ui.problem.textContent = reply.error;
      ui.retry.hidden = false;
    } else render(reply);
  };

  const update = (change?: DestinationChange): Promise<void> => {
    const run = (pending ?? Promise.resolve())
      .then(() => load(change))
      .finally(() => {
        if (pending === run) pending = null;
      });
    pending = run;
    return run;
  };

  const onChoice = (select: HTMLSelectElement, change: () => DestinationChange) => {
    select.addEventListener("change", (event) => {
      if (event.isTrusted) void update(change());
    });
  };
  onChoice(environment, () => ({ environmentId: environment.value }));
  onChoice(project, () => ({ project: project.value === AUTO ? null : project.value }));
  onChoice(thread, () => ({ thread: thread.value === AUTO ? null : thread.value }));
  ui.retry.addEventListener("click", (event) => {
    if (event.isTrusted) void update();
  });
  ui.copy.addEventListener("click", (event) => {
    if (!event.isTrusted) return;
    // Missing on plain HTTP pages other than localhost; one click still selects the command.
    const clipboard: Clipboard | undefined = navigator.clipboard;
    void Promise.resolve(clipboard?.writeText(ui.commandText.textContent)).then(
      () => (ui.copy.textContent = clipboard ? "Copied" : "Select to copy"),
      () => (ui.copy.textContent = "Select to copy"),
    );
  });

  return {
    refresh: () => pending ?? update(),
    /** What a send would go to as shown, or null with the reason already on screen. */
    current: async (): Promise<string | null> => {
      await pending;
      if (view?.fingerprint == null) await update();
      return view?.fingerprint ?? null;
    },
  };
};
