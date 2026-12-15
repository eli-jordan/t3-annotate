# t3-annotate

> **Unofficial.** Not affiliated with, endorsed by, or maintained by T3 Tools, Inc.

The helper for the [t3-annotate Chrome extension](https://github.com/eli-jordan/t3-annotate). It tells the extension which folder and [T3 Code](https://github.com/pingdotgg/t3code) thread a local web server belongs to.

Run it on the computer that runs your app, and leave it open while you annotate:

```sh
npx github:eli-jordan/t3-annotate#helper
```

It listens only on `127.0.0.1` and refuses requests from web pages. It reports the ports, process names, working folders, Git branches and T3 Code thread ids of local servers. It never reports command lines or other environment variables.

Works on Windows, macOS and Linux with Node 22.18 or 24.10 and later.
