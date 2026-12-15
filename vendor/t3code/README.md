# Vendored T3 Code files

Unchanged copies from [T3 Code](https://github.com/pingdotgg/t3code), copyright T3 Tools Inc., MIT (see `LICENSE` here). `vendor.json` records the commit and the file list.

Do not edit these files. To move to another commit, change `commit` in `vendor.json` and run `pnpm sync:t3code`. CI runs `pnpm sync:t3code --check`.

`packages/shared/package.json` is ours: only part of that package is copied, so it lists only what those files import.
