import type { APIRequestContext, BrowserContext } from "@playwright/test";
import type { RunPolicy } from "./envFile.js";
/**
 * The kit's host guard (VISION §10 "Declared hosts, per run" and "Writes stay refused"). Every
 * request and navigation of a run goes to the selected environment's hosts or its declared third
 * parties, whatever BASE_URL says; on a production-safe environment only reads pass, except the
 * declared sign-in call. Defence in depth: the sandbox's network proxy (U-T3-S0-26), outside the
 * test process, stays the outer wall and also catches code that opens its own socket. The proxy
 * filters by host only, so on production-safe the kit is what refuses writes.
 *
 * What the guard covers on a context (each refused request is refused, not only recorded):
 * - browser traffic: the context's route (aborts), plus every handler a test registers with
 *   `page.route` / `context.route`, whose `route.continue()` (with or without a url or method
 *   override) and `route.fallback()` are decided on the request they would really send;
 * - `context.request` and `page.request` (one object) and `route.fetch()`, which runs on it:
 *   decided by host and method before anything is sent;
 * - WebSockets: the context's route, and `connectToServer()` in a test's own WebSocket handler;
 * - `context.unroute()` / `unrouteAll()` cannot remove the guard: it is put back at once.
 */
export type GuardRefusalCode = "BAD_URL" | "SCHEME_REFUSED" | "HOST_NOT_DECLARED" | "WRITE_REFUSED" | "WEBSOCKET_SEND_REFUSED";
export type GuardDecision = {
    ok: true;
} | {
    ok: false;
    code: GuardRefusalCode;
};
/** The pure decision for one request (unit-tested rule by rule). */
export declare function decideRequest(policy: RunPolicy, request: {
    url: string;
    method: string;
}): GuardDecision;
export interface GuardRefusal {
    code: GuardRefusalCode;
    /** The refused host (an identifier); never a path, a query or a body. */
    host: string;
}
/** The refusals of one test and the check that fails it when there were any. */
export declare class GuardRecord {
    private readonly list;
    get refusals(): readonly GuardRefusal[];
    add(code: GuardRefusalCode, rawUrl: string): void;
    /** Throws HOST_GUARD_REFUSED (codes, counts and hosts only) when anything was refused. */
    assertClean(): void;
}
export declare function setStrictGuards(value: boolean): void;
/**
 * Guards an APIRequestContext (the `request` fixture, `context.request`, `page.request`, and
 * `route.fetch()`, which runs on `context.request`): host and method are decided on the URL that
 * is sent; a refused call throws HOST_GUARD_REFUSED before anything leaves. A relative URL is
 * resolved against `baseURL` and refused when there is none. Limit: redirects Playwright follows
 * inside one call are not seen here; the sandbox proxy sees their hosts.
 */
export declare function guardApiRequest(request: APIRequestContext, policy: RunPolicy, baseURL: string | null, record?: GuardRecord): APIRequestContext;
/**
 * Installs the guard on a browser context (see the module comment for what it covers). Every
 * request the guard would refuse is also recorded from the context's `request` event, so the test
 * fails even where a refusal happened outside a route (a redirect hop, which Playwright does not
 * route, among them). The context must be created with `serviceWorkers: 'block'` (the kit forces
 * it): a service worker's requests would not pass the guard.
 */
export declare function installHostGuard(context: BrowserContext, policy: RunPolicy, record?: GuardRecord): Promise<GuardRecord>;
/**
 * A proxy in an environment (the launch's own, or the worker's process environment a launch or a
 * request context inherits) must be the allowed one. Names are matched in any case.
 */
export declare function checkProxyEnv(env: Iterable<[string, unknown]>, allowed: string | null, where: string): void;
interface ProtocolGuardOptions {
    isSetup: () => boolean;
    /** The one proxy a run may use, or none. */
    allowedProxy: () => string | null;
    /** In a worker (or the sandbox, or with a policy active): refuse what is not allowed. */
    enforcing: () => boolean;
    /** Checks the worker's process environment, as it is at the call, for an undeclared proxy. */
    checkProcessEnv: () => void;
}
export declare function installProtocolGuard(connection: object, guard: ProtocolGuardOptions): void;
/**
 * `launchServer` (fifth review of PR #1349): in Playwright 1.62.1 it launches the browser inside the
 * client, so its proxy, switches and environment never reach the protocol hook above. While the kit
 * enforces (a worker, the sandbox, a policy active) it is refused outright, on the public
 * `BrowserType.launchServer` and on the launcher behind it (`_serverLauncher.launchServer`), both
 * on their prototypes: `LAUNCH_SERVER_REFUSED`.
 */
export declare function guardLaunchServer(browserType: object, enforcing: () => boolean): void;
export {};
