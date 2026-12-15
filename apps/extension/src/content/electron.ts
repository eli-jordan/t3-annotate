type Listener = (event: undefined, ...args: ReadonlyArray<any>) => void;

const fromHost = new EventTarget();
const toHost = new EventTarget();
const wrappers = new WeakMap<Listener, EventListener>();

const subscribe = (target: EventTarget, channel: string, listener: Listener): void => {
  const wrapper = (event: Event) =>
    listener(undefined, ...(event as CustomEvent<ReadonlyArray<unknown>>).detail);
  wrappers.set(listener, wrapper);
  target.addEventListener(channel, wrapper);
};

/**
 * What T3 Code's picker gets in place of Electron's IPC. Its build aliases `electron` to this file.
 * Nothing listens on its recording, voice and shortcut channels here.
 */
export const ipcRenderer = {
  on: (channel: string, listener: Listener): void => subscribe(fromHost, channel, listener),
  off: (channel: string, listener: Listener): void => {
    const wrapper = wrappers.get(listener);
    if (wrapper) fromHost.removeEventListener(channel, wrapper);
  },
  send: (channel: string, ...args: ReadonlyArray<unknown>): void => {
    toHost.dispatchEvent(new CustomEvent(channel, { detail: args }));
  },
  sendToHost: (): void => {},
};

/** The host's side, which Electron's main process holds in T3 Code. */
export const pickerHost = {
  on: (channel: string, listener: Listener): void => subscribe(toHost, channel, listener),
  send: (channel: string, ...args: ReadonlyArray<unknown>): void => {
    fromHost.dispatchEvent(new CustomEvent(channel, { detail: args }));
  },
};
