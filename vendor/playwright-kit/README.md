# @robotesta/playwright-kit

The open kit of a Robotesta test repository (VISION §4: the scaffold is the team's own files; the
kit is this package). Apache-2.0 (`LICENSE`, `NOTICE`; owner decision D3-77,
`docs/design/automation/kit-licence.md`). **Not published yet**: `"private": true` stays until the
owner's publish step (U-T2-S1-28's checklist).

It does nothing until a test repository imports it, so it has no runtime switch. It supports
`@playwright/test` ~1.62.1 only (its guard hooks Playwright internals; another version is refused at
start with `KIT_UNSUPPORTED_PLAYWRIGHT`). Its one dependency is `yaml` 2.9.0 (ISC, owner decision on
PR #1349; see `NOTICE`).

## What it does

| Part | Where | Rule (VISION) |
|---|---|---|
| Signed environment file | `src/envFile.ts` | §4, §10: `robotesta.env.yml` is verified against Robotesta's Ed25519 key before anything runs |
| Host guard | `src/hostGuard.ts`, `src/fixtures.ts` | §10: only the selected environment's hosts and its declared third parties, whatever `BASE_URL` says |
| Production-safe | `src/envFile.ts`, `src/hostGuard.ts`, `src/config.ts`, `src/fixtures.ts` | §10: a production-listed host is production-safe whatever its kind; `@prod-safe` tests without `@risk:` only; POST, PUT, PATCH, DELETE refused except the declared sign-in call |
| Setup project | `src/config.ts`, `src/signIn.ts`, `src/authDir.ts` | §10 security of runs item 3: sign-in only in `setup`, trace and video off, `.auth/` never committed or uploaded |
| Secret providers | `src/secrets.ts` | §4, owner O7 c: `secret:NAME` references; Robotesta vault (client interface) and `.env` |
| Account pool | `src/accountPool.ts` | §10 "Data and accounts": one account per worker; `rt-<run>-w<worker>-<n>` |
| Lint rules | `src/eslint/` (`@robotesta/playwright-kit/eslint`) | §4 layer rules, §11 locator order |

## Use (the scaffold's files)

```ts
// playwright.config.ts
import { defineRobotestaConfig } from "@robotesta/playwright-kit";
export default defineRobotestaConfig({ rootDir: import.meta.dirname, roles: ["customer"] }); // import.meta.dirname needs Node 20.11 or newer (the template says engines >=20.11)
```

```ts
// tests/auth.setup.ts — the only place that signs in
import { signInWithForm, test } from "@robotesta/playwright-kit";
import { HomeScreen } from "../src/screens/home.screen"; // locators live in screens (the lint rule raw-locators-only-in-screens)
test("sign in the customer", async ({ signIn }) => {
  await signIn("customer", ({ page, username, password }) =>
    signInWithForm(page, { url: "/login", username, password, signedIn: (p) => new HomeScreen(p).navigation.waitFor() }));
});
```

```ts
// tests/…/*.spec.ts — import test from the kit, never from @playwright/test
import { expect, test } from "@robotesta/playwright-kit";
```

```js
// eslint.config.js (flat config; ESLint 8.57+ or 9)
import robotesta from "@robotesta/playwright-kit/eslint";
export default [robotesta.configs.recommended]; // TypeScript: add @typescript-eslint/parser as languageOptions.parser
```

Run with `ROBOTESTA_ENV=<environment>`; `ROBOTESTA_RUN_ID` names the run (default `local`).

## Trust root (owner/orchestrator decision Q22 (a))

- **In CI and in Robotesta's sandbox**, `robotesta.env.yml` is verified with the key **compiled into
  the kit** (`src/robotestaPublicKey.ts`) and nothing else; `ROBOTESTA_ENV_PUBLIC_KEY` is ignored there.
- **How a run is known to be unattended** (`isUnattended`): any of `CI`, `GITHUB_ACTIONS`,
  `ROBOTESTA_SANDBOX`, `BUILDKITE`, `GITLAB_CI`, `TF_BUILD`, `JENKINS_URL` in
  - the INITIAL environment of this process or of any ancestor (Linux `/proc/<pid>/environ`): what each
    process was started with, which no edit of `process.env` changes, even by code imported before the
    kit (a Playwright worker starts with the runner's edited environment, so the runner's own initial
    environment, and the CI agent's above it, count);
  - or the file `/run/robotesta/sandbox` exists (the marker lane N7's sandbox writes; it also covers
    systems without `/proc`);
  - or `process.env` when the kit was first imported, or now, or an `env` passed to the kit (where
    `/proc` cannot be read this is all there is; see the limits below).
  An edit or an `env` option can only add to this, never take it away.
- **The compiled-in key slot is empty today**: Robotesta's signing side does not exist yet (lane L7,
  U-T2-S1-23). While it is empty, the kit refuses to run in CI and the sandbox
  (`ROBOTESTA_KEY_NOT_BUILT_IN`).
- **On a person's own machine**, `ROBOTESTA_ENV_PUBLIC_KEY=<SPKI PEM or base64 DER>` is accepted, with
  `ROBOTESTA KIT WARNING ROBOTESTA_ENV_PUBLIC_KEY: … (local runs only)` printed on every load; without it,
  the compiled-in key is used.
- **Limit, said plainly: code running in the same process can, in principle, patch anything**, the kit
  included. The kit is one layer. The walls for repository code are the static gates (U-T2-S1-30,
  #1358: they refuse routes, request contexts, `_` members and computed access, and hold scaffold
  changes for a person's review) and the sandbox and its proxy (lane N7, U-T3-S0-26). Concretely,
  the repository's own `playwright.config.ts` runs in the same process as the kit. On a local run it can set `ROBOTESTA_ENV_PUBLIC_KEY` and point `envFile` at a file it signed
  itself, and then reach what that file declares; a local run is the person's own.
- **Where there is no `/proc`** (macOS, Windows, a container without `/proc`), the initial environment
  cannot be read. There, a CI marker deleted from `process.env` BEFORE the kit is first imported (by a
  module the config imports first, or by a `globalSetup`, which also feeds the import-time view) is
  not detected: **only the sandbox's marker file `/run/robotesta/sandbox` covers those systems.**
- A process re-parented to PID 1 (for example `env -i setsid …` started from a `webServer` command or
  from `launchOptions.executablePath`) loses the CI ancestry the kit reads. It is outside the kit, like
  `child_process`; the static gates and the sandbox are the walls for it.
- The other half of the decision belongs to the sandbox (lane N7):
  it injects the key and refuses a run whose `playwright.config.ts` or `robotesta.env.yml` changed
  without a person's review. Lint flags writes to `process.env.ROBOTESTA_*` and the CI markers.

## In Robotesta's sandbox (lane N7)

- The sandbox is known by `ROBOTESTA_SANDBOX=1` in the container's initial environment or the
  read-only marker file `/run/robotesta/sandbox` (`inSandbox()`); neither is read from `process.env`.
- The container has no DNS and no route out but the run's egress proxy, given as
  `ROBOTESTA_PROXY_SERVER=http://<proxy-ip>:3128` in the initial environment (read from the outermost
  process that has it, so repository code cannot redirect it; only `http://` with an IP literal and a
  port is accepted, else `PROXY_INVALID`). `defineRobotestaConfig` sets `use.proxy` for every project,
  and the runtime gives every browser context and API request context the kit guards that proxy: one
  without a proxy gets it, one with another proxy (a `test.use({ proxy })`, a project's edited `use`,
  `request.newContext({ proxy })`) is refused (`PROXY_OVERRIDDEN`).
- Without `ROBOTESTA_PROXY_SERVER` in the sandbox nothing special happens: navigations fail as network
  errors, and the run reads "Inconclusive: environment".
- The sandbox passes `--output <run>/test-results` and `PLAYWRIGHT_JSON_OUTPUT_NAME`, and refuses a
  lockfile whose `@playwright/test` differs from its image's (1.62.1), which matches the peer range.

## The signed environment file

- `robotesta.env.yml` (shape: VISION §4) and its detached signature `robotesta.env.yml.sig`: the base64 Ed25519 signature of the file's exact bytes.
- Refused: a missing file (`ENV_FILE_MISSING`), a missing key (`ENV_PUBLIC_KEY_MISSING`), a key that is not Ed25519 (`ENV_PUBLIC_KEY_INVALID`), no signature (`ENV_SIGNATURE_MISSING`), a signature that does not match (`ENV_SIGNATURE_INVALID`). The config refuses to load, and every worker verifies again, so a file swapped after the config loaded is refused too.
- Strict content: unknown keys, bad host entries, an empty production list, a literal password, data creation on a production-safe environment and a sign-in call off the environment's hosts are refused (`ENV_FILE_INVALID`, with the place, never the value).
- `proxy: "http(s)://host:port"` per environment (optional): the one proxy a run may use outside the sandbox (a team's corporate proxy). Without it, no proxy at all.
- A wildcard may not cover a whole public suffix or a shared hosting domain: `*.com`, `*.example`, `*.co.uk`, `*.vercel.app` are refused; `*.acme-shop.vercel.app` is fine. The list in `src/hosts.ts` is the common cases, not the whole Public Suffix List; a single-label suffix is always refused.
- **Local-only escape:** `ROBOTESTA_KIT_UNSIGNED_LOCAL=true` (exactly) skips the signature. It prints `ROBOTESTA KIT WARNING ROBOTESTA_KIT_UNSIGNED_LOCAL: robotesta.env.yml is NOT verified; loopback hosts and proxy only` on every load, is refused when `CI` is set, refuses any production-safe environment, refuses the file unless every host and third party is loopback (`localhost`, a `….localhost` name, `127.x.x.x`), and refuses a `proxy:` that is not loopback (`localhost`, `127.x.x.x`, `[::1]`; `ENV_UNSIGNED_ESCAPE_REFUSED`). The production list is unsigned then, so it is not trusted: a loopback-only file can never reach a production-listed host.
- **YAML:** read with `yaml` 2.9.0 (ISC, pinned exactly; the owner's choice over a hand-written parser), strictly (`src/envYaml.ts`): one document, no `---` or `%` directives, unique keys, text keys only (`1: x` and `"1": y` would collapse), no merge keys, no anchors, aliases or tags, no block scalars, no `__proto__`/`constructor`/`prototype` keys. Errors carry a line number and a closed reason, never the line's text. The shape is then validated by the kit's own rules.

**Missing piece (not in this item): Robotesta's signing side** — who signs `robotesta.env.yml`, where the private key lives (a KMS or the secret store, never the repository), how a second person confirms a production-list change, and how the public key reaches the run. Recommended home: U-T2-S1-23 (the Robotesta-managed test repository), which writes this file.

## The host guard

**Where it is installed (`src/runtime.ts`).** Not in a fixture that a test file could replace: the kit
listens to Playwright's client instrumentation, which runs for every browser context
(`browser.newContext`, `browser.newPage`, context reuse, `launchPersistentContext`, `connect`) and
every API request context (`request.newContext`, the `request` fixture) the worker creates,
whoever creates it. So `test.use({ context | page | request | browser … })` still gets guarded
contexts. In a Playwright worker:
- a context is refused (`KIT_NOT_ACTIVE`) unless the kit's worker fixture verified the signed file;
  a plain `@playwright/test` test in a kit repository gets no context at all;
- inside a test, a context is refused (`FIXTURE_OVERRIDDEN`) unless the kit's own gate ran for that
  test, so `test.use({ robotestaGate })` cannot switch off the production-safe selection;
- every context's base URL (the `baseURL` option, a `test.use({ baseURL })`, a `request.newContext({ baseURL })`)
  must be one of the environment's hosts (`BASE_URL_NOT_DECLARED`);
- `serviceWorkers: 'block'` is forced on every context, whatever a test asks for;
- on production-safe, no context is made outside a test (hooks carry no tags to check);
- a refusal in a `beforeAll` / `afterAll` hook fails the next test, and the worker at its end;
- the `robotesta` value a test receives is a deep-frozen copy; the guard keeps its own private copy,
  so changing what a test can reach widens nothing;
- every message the client sends to Playwright's server is decided again at the protocol
  (`Connection.sendMessageToServer`), on the call's own params, so a test's own `x._channel.method()`
  meets the same rules: `Route.continue` (url, method), `APIRequestContext.fetch`, `WebSocketRoute`
  `connect` / `sendToServer` / `closeServer` (on production-safe nothing is sent and a close is a plain
  normal close, no code or reason), interception patterns (a guarded context always intercepts
  everything), and in the setup project any tracing, `browser.startTracing`, video or HAR;
- the hooks also sit on Playwright's prototypes (`Route._innerContinue`, `APIRequestContext._innerFetch`,
  `WebSocketRoute.connectToServer`, the route methods of pages and contexts): a call through
  `Object.getPrototypeOf(x).method.call(x)` or after `delete x.method` meets the same decision, and in a
  worker an object the kit did not guard is refused. A missing internal fails closed.

**What it decides.** Every request goes to the environment's hosts or its declared third parties
(`HOST_NOT_DECLARED`); non-web schemes are refused (`SCHEME_REFUSED`). Production-safe (declared, or
any host or third party on the production list): reads only; POST, PUT, PATCH and DELETE are refused
(`WRITE_REFUSED`) except the declared `sign_in` call (method, origin, path and query exactly); a
WebSocket is read-only.

**Every way out of a context, refused, not only recorded:**
- browser traffic, through the context's route;
- a test's own `page.route` / `context.route` handlers: `route.continue()` and `route.fallback()`, with
  or without a url or method override, are decided on the request they would really send;
- `context.request` and `page.request` (one object), and `route.fetch()`, which runs on it: decided by
  host and method before anything is sent; the URL that is checked is the URL that is sent;
- the `request` fixture and any `request.newContext()`;
- WebSockets, and `connectToServer()` in a test's own WebSocket handler; on production-safe a
  WebSocket is read-only even under a test's own `routeWebSocket`: the page's messages are not
  forwarded and `server.send()` is refused (`WEBSOCKET_SEND_REFUSED`);
- `context.unroute()` / `unrouteAll()` cannot remove the guard: it is put back at once;
- pages opened later (popups, `newPage`) carry the same guard on their own routes.

A refusal also fails the test at its end (`HOST_GUARD_REFUSED` with codes, counts and hosts), even
when the test caught the error. Allow-list wildcards are narrow (`*.x` matches sub-domains, never
`x`); production-list wildcards are wide (`*.x` matches `x` too). An entry with a port matches that
port only.

**Which layer catches what (defence in depth).**

| Path out | Kit runtime (this package) | Lint (`@robotesta/playwright-kit/eslint`) | Static gates (U-T2-S1-30, #1358) | Sandbox proxy (U-T3-S0-26) |
|---|---|---|---|---|
| Page traffic, popups, workers, iframes, forms, beacons | refused by host and method | — | — | host only |
| `page.request`, `context.request`, `route.fetch`, `route.continue/fallback` overrides | refused by host and method | flagged | on the parsed code | host only |
| `test.use` / `test.extend` of the kit's fixtures | contexts still guarded; gate and policy checked | `no-guard-override` | on the parsed code | — |
| `unroute` / `unrouteAll` | guard put back | flagged | — | — |
| Recording in the setup project | `SETUP_RECORDING_ON` (effective settings) | `tracing.start` flagged | — | — |
| Node `fetch`, `http`, `net`, `child_process`, raw `playwright`, `createRequire`, computed `import()` / `require()`, `process.binding` | not visible to the kit | `kit-only-io` | on the parsed code | host only |
| A `webServer` command or a `launchOptions.executablePath` that starts a process re-parented to PID 1 (`env -i setsid …`) | not visible: that process loses the CI ancestry and the kit's hooks | config order and `launchOptions` assignments flagged | holds config changes for review | host only |
| Code that edits the kit or Playwright in memory | **a documented limit, not a defect of the kit** (orchestrator decision on PR #1349): code running in the same Node process can patch anything | partly (`_` members, prototypes, `delete`, `process.env`) | the wall: refuses `_` members, routes, request contexts and computed access, and holds scaffold or config changes for a person's review | the wall: the proxy, the markers, and refusing a run whose config changed since review (lane N7) |
| A browser redirect hop (302 from a declared host to an undeclared one) | the hop is not routable in Playwright, so it is sent; the kit records it and **fails the test** | — | — | host only |
| Redirects followed inside one API call | not seen | — | — | host only |
| `routeFromHAR` replies | served from the file (no network); a fallback passes the guard | — | — | host only |
| CDP sessions (`browser.newBrowserCDPSession`, `context.newCDPSession`, `connectOverCDP`) | **refused** in a worker (`CDP_REFUSED`), and every `CDPSession.send` with them: CDP reaches the browser underneath the guard (its own contexts, targets and network) | `kit-only-io` (`newCDPSession`) | on the parsed code | host only |
| Proxies (`test.use({ proxy })`, `browser.newContext` / `request.newContext({ proxy })`, `launchOptions.proxy`, the proxy switches (`proxy-server`, `proxy-pac-url`, `proxy-auto-detect`, `proxy-bypass-list`, `no-proxy-server`, `winhttp-proxy-resolver`) after one dash or two and in any case, `HTTP(S)_PROXY` / `ALL_PROXY` / `FTP_PROXY` / `SOCKS_PROXY` in any case in the launch environment or in the worker's environment, also when a test sets one after the run started) | only the sandbox's proxy, or the one the signed file declares (`proxy:` per environment), else none (`PROXY_NOT_DECLARED` / `PROXY_OVERRIDDEN`); the caller's proxy object is read once and replaced, and the serialized call is checked again at the protocol; the worker's environment is checked again at every launch without its own `env` and every browser or request context | `no-guard-override` (`proxy`, a `test.use(variable)`), `.proxy` / `.launchOptions` assignments, `process.env.*_proxy` writes | on the parsed code | — |
| `browserType.launchServer` (it launches the browser inside the client, where the protocol checks do not run) | **refused** while the kit enforces (a worker, the sandbox, a policy active): `LAUNCH_SERVER_REFUSED`, on `launchServer` and on the launcher behind it (`_serverLauncher.launchServer`); `connect` to a server started elsewhere is not covered by this row | `kit-only-io` (`launchServer`) | on the parsed code | host only |
| Prototype tricks, `delete`, `.prototype` assignment, `Object.defineProperty`, `Reflect` | the guard's hooks are on the prototypes | `kit-only-io` | on the parsed code | — |

The proxy filters by host only, so on production-safe the kit is what refuses writes.

**What still counts as a defect of the kit:** anything reachable through Playwright's or the kit's
public API, and any failure of the trust root that the static gates and the sandbox do not cover.
Repository code patching the kit or Playwright inside the same process is the documented limit above.

## Setup project and `.auth/`

`defineRobotestaConfig` makes projects `setup`, `ui` and `api` (`ui` and `api` depend on `setup`;
`@layer:api` tests run in `api`, the rest in `ui`). The kit's runtime options travel in each
project's metadata, which `test.use` cannot change. `setup` has trace, video and screenshots off,
and writes its output under `.auth/setup-results/`. The `signIn` fixture refuses outside `setup`
(`SIGN_IN_OUTSIDE_SETUP`), and refuses (`SETUP_RECORDING_ON`) when the **effective** trace, video or
screenshot setting of the running test is not off, `test.use` in the setup file included, before any
credential is typed. Any tracing start in the setup project, however it is reached (a prototype call
included), is refused at Playwright's protocol call, and a context there with video or HAR recording
is refused too. It signs one leased account in
per worker and saves `.auth/<role>-w<worker>.json` (directory 0700, file 0600); `ui` and `api` tests use
their worker's file.

The config refuses to load unless git ignores the `.auth` directory itself (so nothing inside can be
un-ignored; `.auth/*` with `!.auth/customer-w0.json` is refused) and tracks nothing in it but a
`.gitignore` (`assertAuthDirProtected`). `assertUploadable(path, { project })` refuses any file under a
`.auth` directory in any case, follows symlinks, and refuses every artifact of the setup project; it is
the check the reporter (U-T2-S1-19) calls before it uploads anything. On production-safe, every
project records nothing.

## Secrets

Values are `SecretValue`s: a string, JSON, `util.inspect`, an error message or the console shows
`[secret NAME]`; `reveal()` is the one read. Errors carry the NAME, never a value; a vault client's
own error is dropped, not chained. Providers: `dotenv` (a local `.env`) and `robotesta-vault`
(`createRobotestaVaultProvider({ client })`: the kit defines `VaultClient.fetchSecret({ name, run,
account })`; no endpoint is called by the kit's tests).

**The customer's own AWS Secrets Manager** (P8-3): the signed file may say `secrets: { provider: aws-secrets-manager, region: eu-west-1, prefix: acme/test/ }`. Then `secret:CHECKOUT_PASSWORD` reads the secret named `acme/test/CHECKOUT_PASSWORD` in that region and the test gets its text as a `SecretValue`. The kit signs the call (AWS Signature V4, no AWS SDK) with the identity your own pipeline already holds, read from the run's initial environment: `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` and, for a role, `AWS_SESSION_TOKEN` (what an OIDC role step leaves behind). Robotesta is not in the path. The region and prefix are checked when the file is read and again before the call; a binary secret is not read; an error names the secret and carries an HTTP status, never a value. Inside Robotesta's sandbox the call goes through the sandbox proxy, so the AWS host must be one the run declares.

Robotesta's own client is `createRobotestaVaultClient()` (U-T2-S1-27), used by default in a Robotesta run whose
environment names a vault. It reads two values of the run's initial environment, `ROBOTESTA_VAULT_URL` and the
run's vault read token `ROBOTESTA_VAULT_TOKEN` (from the run's secrets file), and asks Robotesta for one NAME at a
time, through the sandbox's proxy. Robotesta answers only for that run, only while it runs (the token is cleared
when the run stops running), and only the secrets of the one account the run leased, under fixed names that
Robotesta's signed robotesta.env.yml declares: `ROBOTESTA_TEST_USERNAME`, `ROBOTESTA_TEST_PASSWORD` and
`ROBOTESTA_TEST_TOTP_CODE` (the current one-time code). Any other name is refused. One run holds one account: several
roles in a run, or an account per worker, wait for Robotesta to keep a (role, worker) account vault; other values are
not kept by Robotesta yet.

## Account pool

Provided accounts (declared per role in the signed file, passwords as `secret:` references) go to
workers by parallel index: worker i holds account i, so separate worker processes never collide;
more workers than accounts is refused, and the config caps workers by the account count and the
environment's `sessions.max`. Created accounts are named `rt-<run>-w<worker>-<n>` and removed on release.

## Test data (U-T2-S1-26)

Each environment has its data set in the test repository, `src/data/sets/<environment>.yml`. A test reads it with the
`data` fixture:

```yaml
# src/data/sets/staging.yml
checkout:
  sku: SKU-123
  quantity: 3
  card: "secret:CARD_TOKEN"   # never in the repository: read from the Robotesta vault in a run, .env locally
```

```ts
test("pays with the saved card", async ({ page, data }) => {
  await page.getByLabel("SKU").fill(String(data.get("checkout.sku")));
  const card = data.get("checkout.card"); // a SecretValue: card.reveal() for the one fill that needs it
});
```

A key the set does not hold fails the test with `DATA_KEY_MISSING` (the key only). When the environment declares
`data: create` in `robotesta.env.yml`, a test may make its own records: `data.recordName()` gives the next
`rt-<run>-w<worker>-<n>` name, and `data.created(name, () => deleteIt())` registers how to delete it. When the worker
ends, every record no test removed is swept; one that cannot be removed fails the run with `DATA_SWEEP_FAILED` (with
the record names, so a person can remove them). The sweep runs after the tests, when their own `page` and `request`
are closed: a delete the sweep may call must use a request context of its own (for example
`await playwright.request.newContext()` made inside the delete). Any other strategy refuses records (`DATA_STRATEGY_NOT_CREATE`); a production-safe environment is always
`reserve`.

In a test repository Robotesta manages, Robotesta writes `data: create` into the signed `robotesta.env.yml` for an
environment whose switch 8 ("Test data") a person turned On, and leaves it out for an environment one of whose hosts is
on the production list. The kit reads the strategy from that file only, never the switch: turning switch 8 Off stops
creation once the new file, written without the line, is merged into the repository. Until then, runs from the old
file still create and sweep rt- records.

**Recipes (P8-4).** Instead of writing the create and the delete in every test, a team declares them once, per record
kind, in `src/data/recipes/<environment>.yml`, through the app's own API:

```yaml
# src/data/recipes/staging.yml
order:
  create: { method: POST, path: /api/orders, body: { name: "{name}", sku: "{sku}", qty: 2 }, id: id }
  remove: { method: DELETE, path: "/api/orders/{id}" }
```

`const order = await data.recipe('order', request, { sku: 'A1' })` sends the create through the test's own `request` (so the
host guard and the declared hosts apply as to any call), names the record `rt-<run>-w<worker>-<n>` (`{name}`), reads the new
record's id from the answer's `id` field (dotted for a nested field) and registers the remove with the sweep. `order.id` is
the id; `order.remove()` removes it now. A recipe is data, not code: a method (create POST, PUT or PATCH; remove DELETE or
POST), a path of this app starting with `/` (no host, query, `.` or `..` segment, or `//`), a body of text, numbers and true/false
whose text may hold `{field}` placeholders, and the answer's id field. `{name}` (the record's `rt-` name) and `{id}` (the id the app
answered with, in the remove) are the kit's: a test's own value with either name is refused. Every other placeholder needs a value in
the call. In a path a value is one percent-encoded segment (`.` and `..` are refused). A recipe holds no `secret:` reference. Only on `data: create`; the file is read when the worker starts. The remove runs when the worker ends, after the test's
`request` is closed, on a context the kit opens from the session (cookies) the creating request held and the project's
`baseURL` and `extraHTTPHeaders`. A test whose auth is something else (a token it set on its own context, another base URL) says how
to open the remove's context itself: `data.recipe('order', request, values, { removeVia: () => playwright.request.newContext({ ... }) })`;
the kit disposes it after the remove. Any refusal of the remove, a 404 included, is reported by the sweep (`DATA_SWEEP_FAILED`, with
the record names), so a wrong remove path or base URL never reads as success; a recipe whose app answers 404 for a record that is
already gone says `remove: { ..., missing_is_removed: true }`. A create the app refuses fails the call with `DATA_RECIPE_FAILED` (the
status only, never the answer). A create that answered 2xx but gave no usable id (no JSON, no such field, a number above 2^53: ask the
app for a text id) has left a record behind: the error names it (`rt-...`) and the sweep reports it when the worker ends.

When the environment declares `data: lease`, a test borrows a record a person keeps in the app for testing (a golden
record) and says how to put it back. The records are listed per kind in `src/data/golden/<environment>.yml`:

```yaml
# src/data/golden/staging.yml
order:
  - { id: ORD-1001, total: 120 }   # worker 0's
  - { id: ORD-1002, total: 80 }    # worker 1's
```

```ts
test("refunds an order", async ({ data }) => {
  const order = data.lease("order", async (o) => resetOrder(String(o.get("id")))); // how to put it back
  // ... use order.get("id")
  await order.release(); // optional: the kit resets it when the test ends
});
```

Worker i holds record i of each kind, so two workers never share one; more workers than records fails with
`DATA_LEASE_EXHAUSTED`. Worker i means worker i of one run on one machine: with `--shard`, or two runs at once on the same
environment, every machine's worker 0 takes record 0 (as with the account pool's provided accounts), so give each
concurrent run its own golden file (its own environment) or run them one after the other. The record is reset when the test calls `release()`, else when the test ends, else when the
worker ends. A reset that fails fails the test with `DATA_RESET_FAILED` (the kind and position), keeps the record away
from the worker's later tests, and from a worker Playwright restarts in its place, for the rest of the run
(`DATA_LEASE_IN_USE`; the run keeps a marker in the project's output directory, which Playwright empties when the next
run starts), and is tried again when the worker ends. A record still dirty when its run ends is named in the run's
`DATA_RESET_FAILED`, for a person to put back before the next run. A reset at a test's or the
worker's end runs after the test's own `page` and `request` are closed, so it uses a request context of its own, as a
sweep's delete does. Any other strategy refuses a lease (`DATA_STRATEGY_NOT_LEASE`); a production-safe environment
never leases (a reset is a write).

A derived expected value is checked with `data.derive`, which evaluates the case's formula in the declared grammar
(`+ - * / × ÷`, brackets, `round(x, n)`) over numbers: each input from the object given, else from the data set.
Inputs never come from the screen.

```ts
await expect(total).toHaveText(data.derive("total = price * quantity + shipping", { price: 10.5, quantity: 3 })); // shipping from the set
```

A formula outside the grammar, an input that is not a number, or a division by zero fails with `DATA_DERIVE_INVALID`
(the formula's names only); an input neither given nor in the set fails with `DATA_KEY_MISSING`. The text is the
number written the shortest way, after 15 significant digits unless the formula rounds (`0.1 + 0.2` reads `0.3`).

## Test inbox (U-T2-S1-43, email only)

In a Robotesta run whose test inbox is on, each run has its own email addresses. Type one into a sign-up form,
then wait for the email it sends:

```ts
import { test, expect, testInbox } from "@robotesta/playwright-kit";

test("sign-up sends a code", async ({ page }) => {
  const inbox = testInbox();
  await page.getByLabel("Email").fill(inbox.address(1));
  await page.getByRole("button", { name: "Sign up" }).click();
  const email = await inbox.waitForEmail({ n: 1, subjectIncludes: "confirm", timeoutMs: 60_000 });
  await page.getByLabel("Code").fill(email.codes[0]!);
});
```

`waitForEmail` answers the oldest matching email, with its links (HTML links first) and its 4 to 8 digit codes. It
reads through the sandbox's proxy with the run's own read token, which reads this run's inbox and nothing else.
Outside such a run, every call is refused with `TEST_INBOX_NOT_AVAILABLE`. Other closed codes:
`TEST_INBOX_TIMEOUT`, `TEST_INBOX_READ_FAILED` (the status only, never the body) and `TEST_INBOX_ADDRESS_INVALID`.

## Lint rules (`@robotesta/playwright-kit/eslint`)

| Rule | Refuses |
|---|---|
| `robotesta/locator-order` | XPath of any kind; a CSS `data-testid` selector (use `getByTestId`); CSS without a `// rt-css: <reason>` comment; `getByRole` without a name; `nth`, `first`, `last` |
| `robotesta/raw-locators-only-in-screens` | `getBy…`, `locator`, `$` outside `src/screens/` or `*.screen.ts` (option `screens`: a pattern) |
| `robotesta/no-fixed-waits` | `waitForTimeout`, `setTimeout`, `setInterval`: called, aliased, destructured or imported from `timers/promises` |
| `robotesta/no-secret-literals` | a literal under a password, `pw`, pin, token, secret or key name; text shaped like a live key, token or private key |
| `robotesta/kit-only-io` | `fs`, `child_process`, `http(s)`, `net`, `dns`, `module`, `vm`, HTTP clients, raw `playwright`; `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `createRequire` (called, aliased or off `globalThis`/`window`); computed `import()` / `require()`; `process.binding`/`dlopen`/`kill`; `chromium[k]()`; `browser.newContext`, `browser.newPage`, `request.newContext`, `launch`; `page.request`, `context.request`; `route.continue/fetch/fallback` with a url or method override; `unroute`, `unrouteAll`; `tracing.start`; network calls in an `evaluate` string; `test` from `@playwright/test` by name, namespace, default, `require` or re-export; a route override passed through a variable or a spread; `Object.getPrototypeOf`/`setPrototypeOf`/`defineProperty`, `Reflect.*`, `__proto__`, `.prototype` assignment, `delete x.y`; `newCDPSession`; `page.context().request`; writes to the `robotesta` policy; writes to `process.env.ROBOTESTA_*` and the CI markers; `process.env` used as a whole (an alias, `Object.assign`, `Reflect`, `defineProperty`); any `_`-prefixed member (option `allowPrivate`, default `_id`); `.constructor`; `startTracing`; in `playwright.config.*`, any import before the kit's (option `allow`) |
| `robotesta/no-guard-override` | `test.use` / `test.extend` of a fixture the kit owns: `context`, `page`, `request`, `browser`, `browserName`, `playwright`, `launchOptions`, `connectOptions`, `contextOptions`, `serviceWorkers`, `baseURL`, `proxy`, `trace`, `video`, `screenshot`, `storageState`, `robotesta`, `robotestaGate`, `signIn`, `accounts`, `secrets`, any `_` name, a spread |

## Not in this item

- Robotesta's signing side and key custody (above; recommended U-T2-S1-23).
- The vault endpoint and its authentication (Robotesta-side).
- The per-test request allow-list of `@prod-safe` tests, rate caps and the run window (VISION §10), the Robotesta request header, a declared read list for apps that read through POST (GraphQL).
- The reporter's redaction (U-T2-S1-19), which will call `assertUploadable`.
- Publishing to npm (the owner's step).

## Tests

`pnpm --filter @robotesta/playwright-kit test` (node:test). Browser tests use the preinstalled
Chromium (`KIT_TEST_BROWSER_PATH`, or `/opt/pw-browsers/chromium`) against a loopback server only;
keys are generated per run.
