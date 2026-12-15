# Architecture

t3-annotate lets you mark up a running web app in Chrome and sends the request to the matching [T3 Code](https://github.com/pingdotgg/t3code) thread. It has two programs:

- **The extension** (`apps/extension`) does everything the user sees: picking elements, the draft dialog, choosing a destination and sending.
- **The helper** (`apps/bridge`) answers one question: which folder, Git checkout and thread does the server on this port belong to?

The helper exists because T3 Code does not report a server's working folder, and leaves out some servers the extension needs to find. It uses T3 Code's own method name and result shape, so **T3 Code can take over the helper's job while most of the extension stays as it is**.

Native integration here means building this into T3 Code itself. T3 Code has no plugin API to install it through. Statements about T3 Code describe the commit in [vendor.json](./vendor/t3code/vendor.json).

## Components

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 320, "rankSpacing": 35, "nodeSpacing": 30}}}%%
flowchart TB
  subgraph chrome["Chrome extension · apps/extension"]
    picker["<b>Picker</b><br/>T3 Code's element, region,<br/>drawing and style tools"]
    adapters["<b>Page adapters</b><br/>Replace Electron for the picker;<br/>read React names and files"]
    panel["<b>Draft panel</b><br/>Attachments, instructions,<br/>destination menus, status"]
    worker["<b>Service worker</b><br/>Messages, drafts, screenshots<br/>and site access"]
    matching["<b>Destination matching</b><br/>Picks the project,<br/>worktree and thread"]
    submission["<b>Submission</b><br/>Builds the message T3 Code's<br/>composer would send"]
    bridgeclient["<b>Bridge client</b><br/>Finds the server<br/>behind the page"]
    client["<b>T3 client</b><br/>Pairing, signed sessions,<br/>RPC and uploads"]
    tunnelclient["<b>Tunnel HTTP client</b><br/>Reaches a helper on<br/>a remote machine"]
  end

  subgraph helper["Helper · apps/bridge"]
    endpoint["<b>RPC endpoint</b><br/>127.0.0.1:47832, refuses<br/>web pages"]
    scanner["<b>Port scanner</b><br/>Port to process, thread<br/>and working folder"]
    repository["<b>Repository lookup</b><br/>Folder to checkout<br/>and branch"]
  end

  subgraph t3["T3 Code server"]
    tunnel["<b>Preview tunnel</b><br/>Raw TCP to a<br/>loopback port"]
    orchestration["<b>Orchestration</b><br/>Projects, threads, messages,<br/>attachments"]
    discovery["<b>Server discovery</b><br/>Ports and threads,<br/>but no folders"]
  end

  adapters <--> picker
  picker -->|annotation| panel
  panel <--> worker
  worker --> matching
  worker --> submission
  matching --> bridgeclient
  matching --> client
  submission --> client
  client --> orchestration
  bridgeclient -->|remote| tunnelclient
  tunnelclient --> tunnel
  tunnel --> endpoint
  bridgeclient -->|same machine| endpoint
  endpoint --> scanner
  scanner --> repository
  discovery ~~~ scanner
  scanner -.->|would move into| discovery

  classDef move fill:#d3f9d8,stroke:#2b8a3e,color:#0b2e13
  classDef share fill:#fff3bf,stroke:#e67700,color:#3d2500
  classDef stay fill:#dbe4ff,stroke:#364fc7,color:#101b47
  classDef gone fill:#ffe3e3,stroke:#c92a2a,color:#4a0d0d,stroke-dasharray:5 4
  classDef native fill:#e9ecef,stroke:#495057,color:#212529

  class scanner,repository move
  class matching,submission share
  class adapters,panel,worker,client,bridgeclient stay
  class endpoint,tunnelclient gone
  class picker,orchestration,discovery,tunnel native
```

| Colour      | On native integration                                                              |
| ----------- | ---------------------------------------------------------------------------------- |
| Green       | **Moves into the T3 Code server**, as an addition to its discovery                 |
| Yellow      | **Could become shared T3 Code client code**, since it has little or no Chrome code |
| Blue        | **Stays in the extension**, because it needs Chrome or a signed-in client          |
| Red, dashed | **Goes away**, because it only connects the extension to the helper                |
| Grey        | **Already T3 Code's**. The extension bundles an unchanged copy of the picker       |

## How a request flows

1. The shortcut or popup injects `page-world.js` and `content.js` into the tab.
2. The user marks the page. The picker returns a `PreviewAnnotationPayload`, the type T3 Code's own preview uses. The content script strips secrets and the service worker adds a cropped screenshot.
3. `Destinations` asks T3 Code for its projects and threads, and the helper for the server on the page's port.
4. `matchDestination` picks the target: the saved choice, then the thread that started the app, then an open thread in the same checkout, then a new thread.
5. `Submission` uploads the screenshots, then sends to the existing thread or launches a new one. The request id names the command, so a retry runs only once.

## What makes it ready to integrate

**The helper speaks T3 Code's protocol.** [`bridge.ts`](./packages/protocol/src/bridge.ts) reuses the method `subscribeDiscoveredLocalServers` and spreads T3 Code's `DiscoveredLocalServer` fields. It adds only two:

| Field              | Contents                                 | Used for                                   |
| ------------------ | ---------------------------------------- | ------------------------------------------ |
| `workingDirectory` | The process's folder, or null            | Matching a server to a project             |
| `repository`       | `worktreeRoot`, `mainCheckout`, `branch` | Matching linked worktrees to their project |

**The scanner is adapted from T3 Code's.** `PortScanner.ts` and the two files in `process/` started as T3 Code's files of the same names, and read the same `T3CODE_THREAD_ID` variable. Integration adds the folder lookup to the originals; it does not add a second scanner.

**One class knows the helper exists.** The rest of the extension calls `BridgeClient.findServer(environment, page)` and gets a server or null. Changing where that answer comes from does not touch the matching, panel or submission code. The exception is the "start the helper" message, which `Destinations` and the panel show.

**The picker is not a fork.** `vendor/t3code` holds unchanged copies, and CI fails if they differ from the recorded commit. The build swaps only `electron` and `PageWorldBridge.ts` for our versions. Inside T3 Code's repository, those copies become ordinary imports.

**The output is native already.** Requests arrive as T3 Code preview annotations with attached screenshots, so T3 Code needs no new message type.

## Path to native integration

### Stage 1: T3 Code reports folders, and the helper goes away

In T3 Code:

| Here                                                | Goes to                                                                                       |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| The two fields in `packages/protocol/src/bridge.ts` | `DiscoveredLocalServer` in `packages/contracts/src/preview.ts`, as optional keys              |
| Folder lookup in `PortScanner.ts`                   | `apps/server/src/preview/PortScanner.ts`                                                      |
| `process/windowsProcessEnvironment.ts`              | The same file in `apps/server/src/process`, keeping the parent and command line it also reads |
| `Repository.ts`                                     | `apps/server`, as a service used by discovery                                                 |

In the extension:

- Add the discovery method to `T3Rpc.ts` and have `BridgeClient` call it over the existing T3 Code connection. It needs only the read permission the extension already has.
- Keep the helper as a fallback while older servers are in use. A missing `workingDirectory` key means the server is too old; null means the folder could not be read.
- Once the gaps under [What is not solved yet](#what-is-not-solved-yet) are closed or accepted, delete the helper, `packages/protocol`, `TunnelHttpClient.ts`, `T3Client.tunnelUrl` and the start-the-helper message. `matching.ts` then takes T3 Code's server type. Remote pairing no longer needs T3 Code's terminal permission.

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 320}}}%%
flowchart LR
  extension["<b>Extension</b><br/>Picker, panel,<br/>matching, submission"]
  subgraph server["T3 Code server"]
    rpc["<b>Existing RPC connection</b>"]
    orchestration["<b>Orchestration</b>"]
    discovery["<b>Server discovery</b><br/>plus working folder<br/>and repository"]
  end
  extension --> rpc
  rpc --> orchestration
  rpc --> discovery

  classDef move fill:#d3f9d8,stroke:#2b8a3e,color:#0b2e13
  classDef stay fill:#dbe4ff,stroke:#364fc7,color:#101b47
  classDef native fill:#e9ecef,stroke:#495057,color:#212529
  class discovery move
  class extension stay
  class rpc,orchestration native
```

### Stage 2: the extension moves into T3 Code's repository

This is optional; stage 1 works with the extension still separate.

- `apps/extension` moves across and imports the picker, contracts and shared code directly. `vendor/t3code` and the sync script go away.
- `AnnotationContext.ts` is replaced by the code it was adapted from, `composerContextRecords.ts` and `elementContext.ts`, once those move out of `apps/web` into a shared package.
- `matching.ts` is a pure function and can move to `packages/client-runtime` if other clients want automatic destinations.
- `Dpop.ts` can share more with `packages/client-runtime/src/relay/dpopProof.ts`, which it was adapted from.
- Sent messages can say they came from the extension. They currently use `creationSource: "web"`, because T3 Code has no value for an extension.

## What is not solved yet

- **T3 Code lists fewer servers than the helper.** It returns servers owned by a thread or terminal, plus any address the client passes in `configuredUrls`. The extension would need to pass the page's address so that apps started elsewhere are found.
- **Windows needs more than a new field.** T3 Code's discovery list attributes servers to terminals on Windows, not to agents. Without that, "the thread that started the app" cannot be matched there. The helper does this today.
- **Scanning cost changes.** The helper scans once per request. T3 Code polls while a client is subscribed, so folder and Git lookups should be cached per process.
- **Privacy changes slightly.** Any client with read access to T3 Code would see the working folders of listed servers.
- **An app on a machine without T3 Code still needs the helper.** T3 Code can only inspect processes on its own machine.
- **The change needs T3 Code's agreement.** Its [contributing guide](https://github.com/pingdotgg/t3code/blob/main/CONTRIBUTING.md) closes outside pull requests for new features and for extension or plugin architecture, except small features from vouched contributors. Stage 1 is the smaller request, and would start as an Ideas discussion. A fork is the alternative.

## Rules that keep this possible

1. Keep the helper's result a superset of `DiscoveredLocalServer`. Add a field only when T3 Code could report it too.
2. Keep knowledge of the helper inside `BridgeClient`.
3. Keep `matching.ts` and `AnnotationContext.ts` free of Chrome APIs.
4. Never edit `vendor/t3code`. Adapt it through the build aliases in `apps/extension/scripts/build.ts`.
5. Put no product logic in the helper. It reports facts about servers; the extension decides what they mean.
