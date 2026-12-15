# t3-annotate

> **Unofficial.** This project is not affiliated with, endorsed by, or maintained by T3 Tools, Inc.

Annotate a running web app in Chrome and send the request to the matching [T3 Code](https://github.com/pingdotgg/t3code) thread.

- **Chrome extension:** select elements, mark regions, draw, try style changes, and send them with a screenshot. The picker is T3 Code's own.
- **Helper:** `npx t3-annotate` runs beside your app and works out which project and thread a server belongs to.

Requests arrive in T3 Code as its own preview annotations, so your agent sees the element, its source, your style changes and the screenshot.

## Install

Nothing is published yet, so build both parts from source. You need the Node version in [package.json](./package.json) and pnpm 12.

```sh
git clone https://github.com/eli-jordan/t3-annotate.git
cd t3-annotate
pnpm install
pnpm build
```

1. Open `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked** and pick `apps/extension/dist`.
2. Click the t3-annotate icon, choose **Pair T3 Code…**, and paste a pairing link from T3 Code's connection settings or `npx t3 pair`.
3. Start the helper with `pnpm bridge` and leave it open. Once published, this will be `npx t3-annotate`.

## Use

1. Open your app and press **Ctrl+Shift+K**, or click the icon and choose **Annotate this page**.
2. Mark what you want changed and press **Attach**. Press Ctrl+Shift+K again to add more.
3. Check the project and thread, add instructions, and press **Send to T3**.

**Auto** picks, in order: the thread that started the app, an open thread in the app's checkout (running first, then most recent), or a new thread. Anything you choose yourself is remembered for that app.

Chrome gives screenshot access only after the shortcut or the toolbar icon. If another extension holds Ctrl+Shift+K, set the shortcut at `chrome://extensions/shortcuts`.

## Remote T3 Code

Pair with the remote address and Chrome asks for access to it. Run the helper on the remote machine, beside the app. The extension reaches it through T3 Code's own preview tunnel, so nothing new listens on the network. That tunnel needs T3 Code's terminal permission, which is requested only when pairing with another machine, so the pairing link must grant it.

You can pair several T3 Code servers. An **Environment** menu then appears above Project.

## Security

- The helper listens only on `127.0.0.1` and refuses requests from web pages. Other programs on your computer can read its list of ports, process names, folders, branches and thread ids.
- The extension keeps its T3 Code session in Chrome's extension storage, bound to a key that Chrome will not export. Web pages and content scripts cannot read it.
- Passwords, tokens and form field values are stripped from the page address and HTML. Screenshots show the marked area as it looks, so check them before sending.

## Develop

```sh
pnpm check          # format, lint and types
pnpm test
pnpm sync:t3code    # refresh the copied T3 Code files
```

To release, set the same version in the extension's `manifest.json` and `package.json` and the helper's `package.json`, then push a matching `v*` tag. CI drafts a GitHub release with the extension zip and the npm package. Publishing the draft and running `npm publish` on that package are done by hand.

`vendor/t3code` holds unchanged T3 Code files from the commit in [vendor.json](./vendor/t3code/vendor.json). Don't edit them.

## License

MIT. Parts are adapted from T3 Code, copyright T3 Tools Inc., under the MIT License. See [LICENSE](./LICENSE).
