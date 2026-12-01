import { KitError } from "./errors.js";
import { onAllowList, urlHost } from "./hosts.js";
const NO_NETWORK = new Set(["data:", "blob:", "about:"]);
const NETWORK = new Set(["http:", "https:", "ws:", "wss:"]);
const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
/** The declared sign-in call: same method, origin, path and query (the query is part of the call). */
function isDeclaredSignIn(policy, url, method) {
    const s = policy.signIn;
    return s !== null && s.method === method && s.url.origin === url.origin && s.url.pathname === url.pathname && s.url.search === url.search;
}
/** The pure decision for one request (unit-tested rule by rule). */
export function decideRequest(policy, request) {
    let url;
    try {
        url = new URL(request.url);
    }
    catch {
        return { ok: false, code: "BAD_URL" };
    }
    if (NO_NETWORK.has(url.protocol))
        return { ok: true };
    if (!NETWORK.has(url.protocol))
        return { ok: false, code: "SCHEME_REFUSED" };
    const host = urlHost(url);
    if (!onAllowList(host, policy.hosts) && !onAllowList(host, policy.thirdParties))
        return { ok: false, code: "HOST_NOT_DECLARED" };
    const method = request.method.toUpperCase();
    if (policy.productionSafe && !READ_METHODS.has(method) && !isDeclaredSignIn(policy, url, method))
        return { ok: false, code: "WRITE_REFUSED" };
    return { ok: true };
}
function hostOf(rawUrl) {
    try {
        return new URL(rawUrl).host || "(none)";
    }
    catch {
        return "(bad url)";
    }
}
/** The refusals of one test and the check that fails it when there were any. */
export class GuardRecord {
    list = [];
    get refusals() {
        return this.list;
    }
    add(code, rawUrl) {
        this.list.push({ code, host: hostOf(rawUrl) });
    }
    /** Throws HOST_GUARD_REFUSED (codes, counts and hosts only) when anything was refused. */
    assertClean() {
        if (this.list.length === 0)
            return;
        const byCode = new Map();
        for (const r of this.list)
            byCode.set(r.code, (byCode.get(r.code) ?? new Set()).add(r.host));
        const parts = [...byCode].map(([code, hosts]) => `${code} x${this.list.filter((r) => r.code === code).length} (${[...hosts].join(", ")})`);
        throw new KitError("HOST_GUARD_REFUSED", parts.join("; "));
    }
}
const contextGuards = new WeakMap();
const apiGuards = new WeakMap();
const wsGuards = new WeakMap();
const ownWsHandler = new WeakSet();
const wrappedHandlers = new WeakMap();
const patched = new WeakMap();
const originals = new WeakMap();
/** In a Playwright worker with the kit active, an object without a guard is refused, not let through. */
let strict = false;
export function setStrictGuards(value) {
    strict = value;
}
/**
 * The URL and method a route would really send now (its fallback/continue overrides applied).
 * Fails closed: without the internal that holds the overrides, the request is judged unknown.
 */
function effective(request) {
    const read = request._fallbackOverridesForContinue;
    if (typeof read !== "function")
        return { url: "kit-unsupported:", method: "POST" };
    const o = read.call(request) ?? {};
    return { url: o.url ?? request.url(), method: o.method ?? request.method() };
}
function requireInternal(obj, name) {
    if (typeof obj?.[name] !== "function")
        throw new KitError("KIT_UNSUPPORTED_PLAYWRIGHT", name);
}
/** Replaces `name` on the prototype of `instance` once; returns the original. */
function patchProto(instance, name, make) {
    const proto = Object.getPrototypeOf(instance);
    requireInternal(proto, name);
    const done = patched.get(proto) ?? new Set();
    const kept = originals.get(proto) ?? new Map();
    if (!done.has(name)) {
        const original = proto[name];
        kept.set(name, original);
        proto[name] = make(original);
        done.add(name);
        patched.set(proto, done);
        originals.set(proto, kept);
    }
    return kept.get(name);
}
function abortRoute(route) {
    return route._raceWithTargetClose(route._channel.abort({ errorCode: "blockedbyclient" }, { signal: undefined, timeout: 0 }));
}
/** Every continue of every route (a test's `continue()`, the final fallback) passes its context's decision. */
function hookRoutes(route) {
    patchProto(route, "_raceWithTargetClose", (o) => o);
    patchProto(route, "_innerContinue", (original) => async function (isFallback) {
        const g = this._context ? contextGuards.get(this._context) : undefined;
        const req = this.request();
        if (!g)
            return strict ? abortRoute(this) : original.call(this, isFallback);
        const e = effective(req);
        const d = decideRequest(g.policy, e);
        if (d.ok)
            return original.call(this, isFallback);
        g.note(req, d.code, e.url);
        return abortRoute(this);
    });
}
/**
 * Guards an APIRequestContext (the `request` fixture, `context.request`, `page.request`, and
 * `route.fetch()`, which runs on `context.request`): host and method are decided on the URL that
 * is sent; a refused call throws HOST_GUARD_REFUSED before anything leaves. A relative URL is
 * resolved against `baseURL` and refused when there is none. Limit: redirects Playwright follows
 * inside one call are not seen here; the sandbox proxy sees their hosts.
 */
export function guardApiRequest(request, policy, baseURL, record = new GuardRecord()) {
    if (apiGuards.has(request))
        return request;
    apiGuards.set(request, { policy, baseURL, record });
    patchProto(request, "_innerFetch", (original) => async function (options = {}) {
        const g = apiGuards.get(this);
        if (!g) {
            if (strict)
                throw new KitError("KIT_NOT_ACTIVE", "a request context the kit did not guard");
            return original.call(this, options);
        }
        const raw = options.url !== undefined ? options.url : (options.request?.url() ?? "");
        const method = options.method ?? options.request?.method() ?? "GET";
        let absolute;
        try {
            absolute = g.baseURL ? new URL(raw, g.baseURL).toString() : new URL(raw).toString();
        }
        catch {
            absolute = null;
        }
        const d = absolute === null ? { ok: false, code: "BAD_URL" } : decideRequest(g.policy, { url: absolute, method });
        if (!d.ok) {
            g.record.add(d.code, absolute ?? raw);
            throw new KitError("HOST_GUARD_REFUSED", `${d.code} (${hostOf(absolute ?? raw)})`);
        }
        // The URL that was decided is the URL that is sent.
        return original.call(this, { ...options, url: absolute, method });
    });
    return request;
}
/**
 * Production-safe: a WebSocket is read-only. The page's messages are not forwarded (a page-side
 * handler stops Playwright's automatic forwarding), and nothing can be sent to the server, by the
 * test's own handler either.
 */
function readOnly(ws, server, record, originalOnMessage) {
    // A handler the test sets later replaces this one, and can only forward through server.send (refused below).
    if (!ownWsHandler.has(ws))
        originalOnMessage.call(ws, () => record.add("WEBSOCKET_SEND_REFUSED", ws.url()));
    server.send = () => {
        record.add("WEBSOCKET_SEND_REFUSED", ws.url());
        throw new KitError("HOST_GUARD_REFUSED", `WEBSOCKET_SEND_REFUSED (${hostOf(ws.url())})`);
    };
}
function hookWebSocketRoutes(ws) {
    const originalOnMessage = patchProto(ws, "onMessage", (original) => function (handler) {
        ownWsHandler.add(this);
        return original.call(this, handler);
    });
    patchProto(ws, "connectToServer", (original) => function () {
        const g = wsGuards.get(this);
        if (!g) {
            if (strict) {
                void this.close({ code: 1008, reason: "robotesta host guard" });
                throw new KitError("KIT_NOT_ACTIVE", "a WebSocket the kit did not guard");
            }
            return original.call(this);
        }
        const d = decideRequest(g.policy, { url: this.url(), method: "GET" });
        if (!d.ok) {
            g.record.add(d.code, this.url());
            void this.close({ code: 1008, reason: "robotesta host guard" });
            throw new KitError("HOST_GUARD_REFUSED", `${d.code} (${hostOf(this.url())})`);
        }
        const server = original.call(this);
        if (g.policy.productionSafe)
            readOnly(this, server, g.record, originalOnMessage);
        return server;
    });
}
function guardOf(target) {
    const ctx = typeof target.context === "function" && !("unrouteAll" in target && "newPage" in target) ? target.context() : target;
    return contextGuards.get(ctx);
}
/** A test's own handlers (page or context, prototype calls included) see guarded routes and WebSockets. */
function hookRouteMethods(target) {
    patchProto(target, "route", (original) => function (url, handler, options) {
        const w = (r, req) => {
            hookRoutes(r);
            return handler(r, req);
        };
        wrappedHandlers.set(handler, w);
        return original.call(this, url, w, options);
    });
    patchProto(target, "unroute", (original) => async function (url, handler) {
        try {
            return await original.call(this, url, handler ? (wrappedHandlers.get(handler) ?? handler) : undefined);
        }
        finally {
            await reinstall(this);
        }
    });
    patchProto(target, "routeWebSocket", (original) => function (url, handler) {
        return original.call(this, url, (ws) => {
            hookWebSocketRoutes(ws);
            const g = guardOf(this);
            if (g)
                wsGuards.set(ws, g);
            return handler(ws);
        });
    });
    if ("unrouteAll" in target && "newPage" in target) {
        patchProto(target, "unrouteAll", (original) => async function (options) {
            try {
                return await original.call(this, options);
            }
            finally {
                await reinstall(this);
            }
        });
    }
}
const contextRoutes = new WeakMap();
/** After a removal on a context, the kit's own route is put back (removing it never removes the guard). */
async function reinstall(target) {
    const ours = contextRoutes.get(target);
    if (!ours)
        return;
    const originalsOf = originals.get(Object.getPrototypeOf(target));
    const route = originalsOf?.get("route");
    const unroute = originalsOf?.get("unroute");
    if (!route || !unroute)
        return;
    await unroute.call(target, "**/*", ours).catch(() => undefined);
    await route.call(target, "**/*", ours);
}
function baseUrlOf(context) {
    const b = context._options?.baseURL;
    return typeof b === "string" && b !== "" ? b : null;
}
/**
 * Installs the guard on a browser context (see the module comment for what it covers). Every
 * request the guard would refuse is also recorded from the context's `request` event, so the test
 * fails even where a refusal happened outside a route (a redirect hop, which Playwright does not
 * route, among them). The context must be created with `serviceWorkers: 'block'` (the kit forces
 * it): a service worker's requests would not pass the guard.
 */
export async function installHostGuard(context, policy, record = new GuardRecord()) {
    const existing = contextGuards.get(context);
    if (existing)
        return existing.record;
    // One refusal per request, whichever path saw it first (the request event, a route, a continue).
    const noted = new WeakSet();
    const note = (request, code, url) => {
        if (noted.has(request))
            return;
        noted.add(request);
        record.add(code, url);
    };
    const guard = { policy, record, note };
    contextGuards.set(context, guard);
    context.on("request", (request) => {
        const d = decideRequest(policy, { url: request.url(), method: request.method() });
        if (!d.ok)
            note(request, d.code, request.url());
    });
    guardApiRequest(context.request, policy, baseUrlOf(context), record);
    hookRouteMethods(context);
    const onPage = (page) => hookRouteMethods(page);
    for (const p of context.pages())
        onPage(p);
    context.on("page", onPage);
    const ours = async (route) => {
        hookRoutes(route);
        const e = effective(route.request());
        const d = decideRequest(policy, e);
        if (d.ok) {
            await route.fallback();
            return;
        }
        note(route.request(), d.code, e.url);
        await route.abort("blockedbyclient");
    };
    const oursWs = (ws) => {
        hookWebSocketRoutes(ws);
        wsGuards.set(ws, guard);
        try {
            ws.connectToServer();
        }
        catch {
            // refused and closed by the hook above
        }
    };
    contextRoutes.set(context, ours);
    const originalsOf = originals.get(Object.getPrototypeOf(context));
    await originalsOf.get("route").call(context, "**/*", ours);
    await originalsOf.get("routeWebSocket").call(context, /.*/, oursWs);
    return record;
}
const FULL_GLOB = "**/*";
function coversEverything(patterns, websocket) {
    if (!Array.isArray(patterns))
        return false;
    return patterns.some((p) => p.glob === FULL_GLOB || (p.regexSource === ".*" && !p.regexFlags) || (websocket && p.regexSource === ".*"));
}
/** Chromium takes a switch after one dash or two (and, on Windows, in any case): every spelling is refused. */
const PROXY_ARGS = /^--?(proxy-server|proxy-pac-url|proxy-auto-detect|proxy-bypass-list|no-proxy-server|winhttp-proxy-resolver)(=|$)/i;
const PROXY_ENV_NAMES = /^(http|https|all|ftp|socks)_proxy$/i;
/**
 * A proxy in an environment (the launch's own, or the worker's process environment a launch or a
 * request context inherits) must be the allowed one. Names are matched in any case.
 */
export function checkProxyEnv(env, allowed, where) {
    for (const [name, value] of env) {
        if (PROXY_ENV_NAMES.test(name) && typeof value === "string" && value !== "" && value.replace(/\/$/, "") !== allowed) {
            throw new KitError("PROXY_NOT_DECLARED", `${name} in the ${where}`);
        }
    }
}
/**
 * A browser launch may name a proxy three ways: the `proxy` option, Chromium switches, and the
 * proxy variables of the environment the browser starts with. Each must be the allowed one.
 */
function checkLaunch(params, allowed, processEnv) {
    const proxy = params?.proxy;
    if (proxy) {
        const server = typeof proxy.server === "string" ? proxy.server.replace(/\/$/, "") : null;
        if (allowed === null)
            throw new KitError("PROXY_NOT_DECLARED", "launch proxy");
        if (server !== allowed || Object.entries(proxy).some(([k, v]) => k !== "server" && v !== undefined && v !== null))
            throw new KitError("PROXY_OVERRIDDEN", "launch proxy");
    }
    const args = Array.isArray(params?.args) ? params.args : [];
    if (args.some((a) => typeof a === "string" && PROXY_ARGS.test(a)))
        throw new KitError("PROXY_NOT_DECLARED", "a proxy switch in the launch arguments");
    if (Array.isArray(params?.env)) {
        const env = params.env;
        checkProxyEnv(env.filter((e) => typeof e.name === "string").map((e) => [e.name, e.value]), allowed, "launch environment");
    }
    else {
        // No env of its own: the browser inherits the worker's environment as it is NOW.
        processEnv();
    }
}
export function installProtocolGuard(connection, guard) {
    const isSetup = guard.isSetup;
    patchProto(connection, "sendMessageToServer", (original) => async function (object, method, params, options) {
        const send = (m, p) => original.call(this, object, m, p, options);
        const type = object?._type;
        if (guard.enforcing()) {
            // CDP reaches the browser underneath Playwright: its own contexts, targets and network.
            if ((type === "Browser" && method === "newBrowserCDPSession") || (type === "BrowserContext" && method === "newCDPSession") || type === "CDPSession") {
                throw new KitError("CDP_REFUSED", `${type}.${method}`);
            }
            if (type === "BrowserType" && /^(launch|launchPersistentContext|launchServer|connectOverCDP)$/.test(method)) {
                if (method === "connectOverCDP")
                    throw new KitError("CDP_REFUSED", "connectOverCDP");
                checkLaunch(params, guard.allowedProxy(), guard.checkProcessEnv);
            }
            // The serialized params are what the server will use (no getter can answer twice here).
            if ((type === "Browser" && /^newContext/.test(method)) || (type === "Playwright" && method === "newRequest") || (type === "BrowserType" && method === "launchPersistentContext")) {
                // A variable set after the policy became active (a test's own process.env write) is seen here.
                guard.checkProcessEnv();
                const proxy = params?.proxy;
                const server = proxy && typeof proxy.server === "string" ? proxy.server.replace(/\/$/, "") : null;
                const allowed = guard.allowedProxy();
                if (server !== allowed || (proxy && Object.entries(proxy).some(([k, v]) => k !== "server" && v !== undefined && v !== null))) {
                    throw new KitError(allowed === null ? "PROXY_NOT_DECLARED" : "PROXY_OVERRIDDEN", `${type}.${method}`);
                }
            }
        }
        if (isSetup()) {
            const recording = (type === "Tracing" && (method === "tracingStart" || method === "tracingStartChunk")) ||
                (type === "Browser" && method === "startTracing") ||
                ((type === "Browser" || type === "BrowserType") && /newContext|launchPersistentContext/.test(method) && (params?.recordVideo || params?.recordHar));
            if (recording)
                throw new KitError("SETUP_RECORDING_ON", `${type}.${method} in the setup project`);
        }
        if (type === "Route" && method === "continue") {
            const g = object._context ? contextGuards.get(object._context) : undefined;
            const req = object.request?.();
            const url = typeof params?.url === "string" ? params.url : (req?.url() ?? "");
            const m = typeof params?.method === "string" ? params.method : (req?.method() ?? "GET");
            if (!g)
                return strict ? send("abort", { errorCode: "blockedbyclient" }) : send(method, params);
            const d = decideRequest(g.policy, { url, method: m });
            if (d.ok)
                return send(method, params);
            if (req)
                g.note(req, d.code, url);
            else
                g.record.add(d.code, url);
            return send("abort", { errorCode: "blockedbyclient" });
        }
        if (type === "APIRequestContext" && method === "fetch") {
            const g = apiGuards.get(object);
            if (!g) {
                if (strict)
                    throw new KitError("KIT_NOT_ACTIVE", "a request context the kit did not guard");
                return send(method, params);
            }
            const raw = typeof params?.url === "string" ? params.url : "";
            let absolute;
            try {
                absolute = g.baseURL ? new URL(raw, g.baseURL).toString() : new URL(raw).toString();
            }
            catch {
                absolute = null;
            }
            const m = typeof params?.method === "string" ? params.method : "GET";
            const d = absolute === null ? { ok: false, code: "BAD_URL" } : decideRequest(g.policy, { url: absolute, method: m });
            if (!d.ok) {
                g.record.add(d.code, absolute ?? raw);
                throw new KitError("HOST_GUARD_REFUSED", `${d.code} (${hostOf(absolute ?? raw)})`);
            }
            return send(method, { ...params, url: absolute });
        }
        if (type === "WebSocketRoute") {
            const g = wsGuards.get(object);
            const wsUrl = typeof object.url === "function" ? object.url() : "";
            if (!g) {
                if (strict && (method === "connect" || method === "sendToServer" || method === "closeServer"))
                    throw new KitError("KIT_NOT_ACTIVE", "a WebSocket the kit did not guard");
                return send(method, params);
            }
            if (method === "connect") {
                const d = decideRequest(g.policy, { url: wsUrl, method: "GET" });
                if (!d.ok) {
                    g.record.add(d.code, wsUrl);
                    throw new KitError("HOST_GUARD_REFUSED", `${d.code} (${hostOf(wsUrl)})`);
                }
            }
            if (g.policy.productionSafe && method === "sendToServer") {
                // Read-only: nothing reaches a production socket, forwarded or sent.
                g.record.add("WEBSOCKET_SEND_REFUSED", wsUrl);
                return undefined;
            }
            if (g.policy.productionSafe && method === "closeServer") {
                // A close code and reason carry data too: a plain normal close only.
                return send(method, { ...params, code: 1000, reason: "" });
            }
            return send(method, params);
        }
        if (type === "BrowserContext" && (method === "setNetworkInterceptionPatterns" || method === "setWebSocketInterceptionPatterns")) {
            // A guarded context always keeps intercepting everything: a pattern list without the
            // catch-all (a test's own `_channel` call, or a removal before the guard is put back) gets it added.
            const ws = method === "setWebSocketInterceptionPatterns";
            if (contextGuards.has(object) && !coversEverything(params?.patterns, ws)) {
                const all = ws ? { regexSource: ".*", regexFlags: "" } : { glob: FULL_GLOB };
                return send(method, { ...params, patterns: [...(params?.patterns ?? []), all] });
            }
        }
        return send(method, params);
    });
}
/**
 * `launchServer` (fifth review of PR #1349): in Playwright 1.62.1 it launches the browser inside the
 * client, so its proxy, switches and environment never reach the protocol hook above. While the kit
 * enforces (a worker, the sandbox, a policy active) it is refused outright, on the public
 * `BrowserType.launchServer` and on the launcher behind it (`_serverLauncher.launchServer`), both
 * on their prototypes: `LAUNCH_SERVER_REFUSED`.
 */
export function guardLaunchServer(browserType, enforcing) {
    const refuse = (original) => function (...args) {
        if (enforcing())
            return Promise.reject(new KitError("LAUNCH_SERVER_REFUSED", "launchServer starts a browser outside the kit's checks"));
        return original.apply(this, args);
    };
    patchProto(browserType, "launchServer", refuse);
    const launcher = browserType._serverLauncher;
    if (typeof launcher !== "object" || launcher === null)
        throw new KitError("KIT_UNSUPPORTED_PLAYWRIGHT", "_serverLauncher");
    patchProto(launcher, "launchServer", refuse);
}
