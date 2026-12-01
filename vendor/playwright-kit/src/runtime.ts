import { createRequire } from "node:module";
import { chromium, test as base } from "@playwright/test";
import type { APIRequestContext, BrowserContext } from "@playwright/test";
import { sandboxProxy, type RunPolicy } from "./envFile.js";
import { KitError } from "./errors.js";
import { checkProxyEnv, GuardRecord, guardApiRequest, guardLaunchServer, installHostGuard, installProtocolGuard, setStrictGuards } from "./hostGuard.js";
import { onAllowList, urlHost } from "./hosts.js";

/**
 * The kit's hold on a Playwright worker. Instead of trusting the fixtures a test file may replace
 * with `test.use({ context | page | request | browser … })`, the kit listens to Playwright's own
 * client instrumentation, which runs for EVERY browser context (`browser.newContext`, `newPage`,
 * context reuse, `launchPersistentContext`, `connect`) and EVERY API request context
 * (`request.newContext`, the `request` fixture) created in the process, whoever created it:
 * - each one gets the host guard before it is handed out, and its service workers are blocked;
 * - its base URL must be one of the environment's own hosts;
 * - in a Playwright worker, a context is refused unless the kit's own policy is active (its worker
 *   fixture ran) and, inside a test, unless the kit's own gate ran for that test (test.use cannot
 *   swap the gate or the policy out);
 * - on production-safe, no context is made outside a test (hooks have no tags to check).
 * Arbitrary code in the test process could still undo this; that is what the lint rules, the
 * static gates (U-T2-S1-30) and the sandbox proxy (U-T3-S0-26) are for.
 */

interface Listener {
  onApiCallBegin?(apiZone: unknown, data: { type?: string; method?: string }): void;
  runBeforeCreateBrowserContext?(options: Record<string, unknown>): Promise<void>;
  runAfterCreateBrowserContext?(context: BrowserContext): Promise<void>;
  runBeforeCreateRequestContext?(options: Record<string, unknown>): Promise<void>;
  runAfterCreateRequestContext?(context: APIRequestContext): Promise<void>;
}
interface Instrumentation {
  addListener(l: Listener): void;
  removeListener(l: Listener): void;
}

interface CurrentTest {
  testId: string;
  records: GuardRecord[];
  /** The setup project signs in: nothing may record there. */
  setup: boolean;
}

const state: {
  policy: RunPolicy | null;
  test: CurrentTest | null;
  hookRecords: GuardRecord[];
  pendingRequestOptions: Record<string, unknown>[];
} = { policy: null, test: null, hookRecords: [], pendingRequestOptions: [] };

/** The test-facing copies of the active policy (frozen; the guard never reads them). */
const genuine = new WeakSet<object>();

/** The Playwright version the guard's hooks were checked on (the peer range is ~1.62.1). */
const SUPPORTED = /^1\.62\./;

function clonePolicy(p: RunPolicy): RunPolicy {
  return {
    ...p,
    hosts: p.hosts.map((h) => ({ ...h })),
    thirdParties: p.thirdParties.map((h) => ({ ...h })),
    production: p.production.map((h) => ({ ...h })),
    signIn: p.signIn ? { method: p.signIn.method, url: new URL(p.signIn.url.href) } : null,
    accounts: Object.fromEntries(Object.entries(p.accounts).map(([r, list]) => [r, list.map((a) => ({ ...a }))])),
  };
}

function deepFreeze<T>(v: T): T {
  if (v !== null && typeof v === "object" && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v as object)) deepFreeze((v as Record<string, unknown>)[k]);
  }
  return v;
}

/** In a Playwright Test worker (the runner sets TEST_WORKER_INDEX); a plain script is not one. */
function inWorker(): boolean {
  return process.env.TEST_WORKER_INDEX !== undefined;
}

type Where = { kind: "test"; testId: string } | { kind: "hook" } | { kind: "outside" };

function where(): Where {
  let info: { testId: string; _currentHookType?: () => string | undefined };
  try {
    info = base.info() as unknown as typeof info;
  } catch {
    return { kind: "outside" };
  }
  const hook = info._currentHookType?.();
  if (hook === "beforeAll" || hook === "afterAll") return { kind: "hook" };
  return { kind: "test", testId: info.testId };
}

/** The policy may make this context now? Throws the refusal; returns the record to use. */
function admit(): { policy: RunPolicy; record: GuardRecord } | null {
  const policy = state.policy;
  if (!policy) {
    if (inWorker()) throw new KitError("KIT_NOT_ACTIVE", "the kit's worker fixture did not run (was it replaced with test.use?)");
    return null;
  }
  const w = inWorker() ? where() : ({ kind: "outside" } as Where);
  if (w.kind === "test") {
    if (!state.test || state.test.testId !== w.testId) throw new KitError("FIXTURE_OVERRIDDEN", "the kit's gate did not run for this test (was it replaced with test.use?)");
    const record = new GuardRecord();
    state.test.records.push(record);
    return { policy, record };
  }
  if (policy.productionSafe && inWorker()) throw new KitError("TEST_NOT_PROD_SAFE", "no browser or request context outside a test on a production-safe environment");
  const record = new GuardRecord();
  state.hookRecords.push(record);
  return { policy, record };
}

/** The sandbox's proxy (from the initial environment; null outside the sandbox). */
const SANDBOX_PROXY = sandboxProxy();

/**
 * The one proxy a run may use: the sandbox's egress proxy, else the proxy the signed file declares
 * for the environment, else none.
 */
function allowedProxy(): string | null {
  return SANDBOX_PROXY?.server ?? state.policy?.proxy ?? null;
}

/** Is the kit deciding proxies now (in the sandbox, in a worker, or once a policy is active)? */
function enforcingProxies(): boolean {
  return SANDBOX_PROXY !== null || state.policy !== null || inWorker();
}

/**
 * Every browser and request context gets exactly the allowed proxy, or none. The caller's proxy
 * object is read once (a getter cannot answer differently later) and is then REPLACED with a fresh
 * one; a proxy that is not the allowed one, or carries anything but the server (a bypass list), is
 * refused. The key is always defined, so Playwright's own option filling cannot add one afterwards.
 */
function enforceProxy(options: Record<string, unknown>): void {
  if (!enforcingProxies()) return;
  const allowed = allowedProxy();
  const given = options.proxy as Record<string, unknown> | undefined | null;
  if (given !== undefined && given !== null) {
    const snapshot = { ...given };
    const server = typeof snapshot.server === "string" ? snapshot.server.replace(/\/$/, "") : null;
    const extra = Object.entries(snapshot).some(([k, v]) => k !== "server" && v !== undefined && v !== null);
    if (allowed === null) throw new KitError("PROXY_NOT_DECLARED", "the signed robotesta.env.yml declares no proxy");
    if (server !== allowed || extra) throw new KitError("PROXY_OVERRIDDEN", SANDBOX_PROXY ? "the sandbox's egress proxy is the only way out" : "only the proxy the signed file declares");
  }
  options.proxy = allowed ? { server: allowed } : undefined;
}

/**
 * In a worker, a proxy in the process environment (which browsers and tools inherit) must be the
 * allowed one. Checked when the policy becomes active and again at every launch without its own
 * env and every browser or request context (hostGuard.ts), so a later `process.env` write is seen.
 */
function checkProxyEnvironment(): void {
  if (!inWorker()) return;
  checkProxyEnv(Object.entries(process.env), allowedProxy(), "worker environment");
}

function checkBase(policy: RunPolicy, baseURL: unknown): void {
  if (baseURL === undefined || baseURL === null || baseURL === "") return;
  let url: URL;
  try {
    url = new URL(String(baseURL));
  } catch {
    throw new KitError("BASE_URL_NOT_DECLARED", "baseURL is not a URL");
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || !onAllowList(urlHost(url), policy.hosts)) {
    throw new KitError("BASE_URL_NOT_DECLARED", `baseURL is not a host of environment ${policy.environment}`);
  }
}

const TRACING_STARTS = new Set(["tracingStart", "tracingStartChunk"]);

const listener: Listener = {
  // Recording in the setup project is refused at the protocol call, whoever starts it (a prototype call included).
  onApiCallBegin(_zone, data) {
    if (state.test?.setup && data?.type === "Tracing" && TRACING_STARTS.has(data.method ?? "")) {
      throw new KitError("SETUP_RECORDING_ON", "tracing in the setup project");
    }
  },
  async runBeforeCreateBrowserContext(options) {
    enforceProxy(options);
    if (!state.policy) return;
    if (state.test?.setup && options.recordVideo) throw new KitError("SETUP_RECORDING_ON", "video in the setup project");
    if (state.test?.setup && options.recordHar) throw new KitError("SETUP_RECORDING_ON", "HAR in the setup project");
    // Forced whatever the test asked for: a service worker's requests would bypass the guard.
    options.serviceWorkers = "block";
    checkBase(state.policy, options.baseURL);
  },
  async runAfterCreateBrowserContext(context) {
    let admitted: ReturnType<typeof admit>;
    try {
      admitted = admit();
      // The proxy a context is created with is checked at the protocol, on the serialized params (hostGuard.ts).
      if (admitted) checkBase(admitted.policy, (context as unknown as { _options?: { baseURL?: unknown } })._options?.baseURL);
    } catch (e) {
      await context.close().catch(() => undefined);
      throw e;
    }
    if (admitted) await installHostGuard(context, admitted.policy, admitted.record);
  },
  async runBeforeCreateRequestContext(options) {
    enforceProxy(options);
    if (!state.policy) return;
    checkBase(state.policy, options.baseURL);
    state.pendingRequestOptions.push(options);
  },
  async runAfterCreateRequestContext(context) {
    const options = state.pendingRequestOptions.shift();
    let admitted: ReturnType<typeof admit>;
    try {
      admitted = admit();
      if (admitted) {
        // Every pending set is checked (they are filled in by now): a concurrent creation never borrows a checked base.
        for (const o of [options, ...state.pendingRequestOptions]) if (o) checkBase(admitted.policy, o.baseURL);
      }
    } catch (e) {
      await context.dispose().catch(() => undefined);
      throw e;
    }
    if (!admitted) return;
    const baseURL = typeof options?.baseURL === "string" && options.baseURL !== "" ? options.baseURL : null;
    guardApiRequest(context, admitted.policy, baseURL, admitted.record);
  },
};

// Refuse to start on a Playwright the guard's hooks were not checked on (they are internals).
const playwrightVersion = (createRequire(import.meta.url)("@playwright/test/package.json") as { version: string }).version;
if (!SUPPORTED.test(playwrightVersion)) throw new KitError("KIT_UNSUPPORTED_PLAYWRIGHT", `@playwright/test ${playwrightVersion}; the kit supports ~1.62.1`);
const instrumentation = (chromium as unknown as { _instrumentation?: Instrumentation })._instrumentation;
if (!instrumentation || typeof instrumentation.addListener !== "function") throw new KitError("KIT_UNSUPPORTED_PLAYWRIGHT", "no client instrumentation");
instrumentation.addListener(listener);
const connection = (chromium as unknown as { _connection?: object })._connection;
if (!connection) throw new KitError("KIT_UNSUPPORTED_PLAYWRIGHT", "no client connection");
const enforcing = () => inWorker() || SANDBOX_PROXY !== null || state.policy !== null;
installProtocolGuard(connection, {
  isSetup: () => state.test?.setup === true,
  allowedProxy,
  enforcing,
  checkProcessEnv: checkProxyEnvironment,
});
guardLaunchServer(chromium, enforcing);

/**
 * Called by the kit's worker fixture only. The guard keeps a private deep copy of the verified
 * policy; the returned value, the one tests receive as `robotesta`, is a separate deep-frozen
 * copy: nothing a test can reach is read by the guard.
 */
export function activatePolicy(verified: RunPolicy): RunPolicy {
  state.policy = clonePolicy(verified);
  checkProxyEnvironment();
  // In a Playwright worker, a route, request context or WebSocket without a guard is refused.
  setStrictGuards(inWorker());
  const forTests = deepFreeze(clonePolicy(verified));
  genuine.add(forTests);
  activeForTests = forTests;
  return forTests;
}

let activeForTests: RunPolicy | null = null;

/** Called at the end of the worker: refusals made in hooks (beforeAll/afterAll) fail the run. */
export function endWorker(): void {
  const records = state.hookRecords.splice(0);
  for (const r of records) r.assertClean();
}

export function isActivePolicy(policy: unknown): boolean {
  return typeof policy === "object" && policy !== null && genuine.has(policy) && activeForTests === policy;
}

/** Called by the kit's gate at the start of a test. A refusal made in a hook before it fails this test. */
export function beginTest(testId: string, baseURL: string | undefined, setup: boolean, hookType: unknown): void {
  if (!state.policy) throw new KitError("KIT_NOT_ACTIVE");
  if (typeof hookType !== "function") throw new KitError("KIT_UNSUPPORTED_PLAYWRIGHT", "no _currentHookType");
  for (const r of state.hookRecords.splice(0)) r.assertClean();
  checkBase(state.policy, baseURL);
  // Run after Playwright's own listener, so options are complete when they are checked.
  instrumentation!.removeListener(listener);
  instrumentation!.addListener(listener);
  state.test = { testId, records: [], setup };
}

/** Called by the kit's gate at the end of a test: throws HOST_GUARD_REFUSED when anything was refused. */
export function endTest(): void {
  const t = state.test;
  state.test = null;
  for (const r of t?.records ?? []) r.assertClean();
}
