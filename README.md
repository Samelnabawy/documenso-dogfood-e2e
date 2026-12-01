# documenso-dogfood-e2e

End-to-end tests for [Samelnabawy/documenso-dogfood](https://github.com/Samelnabawy/documenso-dogfood),
our copy of Documenso v2.17.0. This repository holds the tests; the copy holds the app.

Two groups of tests, run by one CI workflow against a running copy of the app:

| Folder | What | Licence |
|---|---|---|
| `documenso/app-tests/` | Documenso's own Playwright suite (125 spec files, 1,098 tests), taken unchanged from the copy's `packages/app-tests` | AGPL-3.0 (`documenso/LICENSE`, `documenso/NOTICE.md`) |
| `robotesta/` | Our own tests, written with `@robotesta/playwright-kit` | Apache-2.0 |

The workflow checks out the copy, starts it, runs both groups and uploads one artifact named
`playwright-results`.
