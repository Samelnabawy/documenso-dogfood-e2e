import { child, children, comments, fileName, memberName, staticString } from "./types.js";
/**
 * The scaffold's layer and safety rules (VISION §4 "Layer rules", §11 "Locator order").
 * Locator order: test ID; role and name; label or text; stable CSS with a reason; never XPath
 * (positional or not), never a position.
 */
const LOCATOR_METHODS = new Set(["getByTestId", "getByRole", "getByLabel", "getByText", "getByPlaceholder", "getByAltText", "getByTitle", "locator", "$", "$$", "$eval", "$$eval"]);
function isXpath(selector) {
    const s = selector.trim();
    return s.startsWith("xpath=") || s.startsWith("/") || s.startsWith("(/") || s.startsWith("..");
}
function hasReasonComment(context, node) {
    const line = node.loc?.start.line;
    if (line === undefined)
        return false;
    return comments(context).some((c) => {
        const end = c.loc?.end.line;
        return end !== undefined && (end === line || end === line - 1) && /rt-css:\s*\S/.test(c.value);
    });
}
const locatorOrder = {
    meta: {
        type: "problem",
        docs: { description: "Locator order: test ID; role and name; label or text; stable CSS with a reason; never XPath or a position." },
        messages: {
            noXpath: "XPath is never a locator here: use getByTestId, then getByRole with a name, then getByLabel or getByText.",
            useTestId: "Select a test ID with getByTestId(), not a CSS attribute selector.",
            cssNeedsReason: "A CSS locator needs a reason: add a `// rt-css: <why no test ID, role or label fits>` comment on the line above.",
            roleNeedsName: "getByRole() needs a name: { name: '…' }.",
            positional: "Never locate by position (nth, first, last): it breaks when the screen changes.",
        },
        schema: [],
    },
    create(context) {
        return {
            CallExpression(node) {
                const callee = child(node, "callee");
                const name = memberName(callee);
                if (name === null)
                    return;
                const args = children(node, "arguments");
                if (name === "locator" || name === "$" || name === "$$") {
                    const selector = staticString(args[0]);
                    if (selector === null)
                        return;
                    if (isXpath(selector))
                        context.report({ node, messageId: "noXpath" });
                    else if (/\[\s*data-test(?:-?id)?\s*[\]=~^$*|]/i.test(selector))
                        context.report({ node, messageId: "useTestId" });
                    else if (!selector.startsWith("internal:") && !hasReasonComment(context, node))
                        context.report({ node, messageId: "cssNeedsReason" });
                    return;
                }
                if (name === "getByRole") {
                    const opts = args[1];
                    const hasName = opts?.type === "ObjectExpression" && children(opts, "properties").some((p) => memberKey(p) === "name");
                    if (!hasName)
                        context.report({ node, messageId: "roleNeedsName" });
                    return;
                }
                if (name === "nth" || ((name === "first" || name === "last") && args.length === 0 && child(callee, "object")?.type === "CallExpression")) {
                    context.report({ node, messageId: "positional" });
                }
            },
        };
    },
};
function memberKey(prop) {
    if (prop.type !== "Property")
        return null;
    const key = child(prop, "key");
    if (!key)
        return null;
    if (key.type === "Identifier")
        return key.name;
    return staticString(key);
}
function isScreenFile(file, pattern) {
    return pattern.test(file.replace(/\\/g, "/"));
}
const DEFAULT_SCREENS = "(^|/)src/screens/|\\.screen\\.[cm]?[jt]sx?$";
const rawLocatorsOnlyInScreens = {
    meta: {
        type: "problem",
        docs: { description: "Locators live in screens (one getter per element); flows and tests use the screens." },
        messages: { rawLocator: "`{{name}}` belongs in a screen (src/screens/…): tests and flows hold steps and assertions only." },
        schema: [{ type: "object", properties: { screens: { type: "string" } }, additionalProperties: false }],
    },
    create(context) {
        const pattern = new RegExp(context.options[0]?.screens ?? DEFAULT_SCREENS);
        if (isScreenFile(fileName(context), pattern))
            return {};
        return {
            CallExpression(node) {
                const name = memberName(child(node, "callee"));
                if (name !== null && LOCATOR_METHODS.has(name))
                    context.report({ node, messageId: "rawLocator", data: { name } });
            },
        };
    },
};
const WAITS = new Set(["waitForTimeout", "setTimeout", "setInterval"]);
const TIMER_MODULES = new Set(["timers", "timers/promises", "node:timers", "node:timers/promises"]);
/** Is this identifier a key of an object literal (`{ setTimeout: 1 }`), not a use of the name? */
function isObjectLiteralKey(node) {
    const parent = node.parent;
    return parent?.type === "Property" && child(parent, "key") === node && parent.parent?.type === "ObjectExpression" && parent.shorthand !== true;
}
const noFixedWaits = {
    meta: {
        type: "problem",
        docs: { description: "No fixed waits: Playwright waits on its own." },
        messages: { fixedWait: "No fixed waits ({{name}}): wait for what the user would see, with an expect or a locator." },
        schema: [],
    },
    create(context) {
        return {
            // Calls, aliases (`const w = setTimeout`), destructuring (`const { waitForTimeout } = page`), members.
            Identifier(node) {
                const name = node.name;
                if (WAITS.has(name) && !isObjectLiteralKey(node))
                    context.report({ node, messageId: "fixedWait", data: { name } });
            },
            CallExpression(node) {
                const callee = child(node, "callee");
                const prop = callee?.type === "MemberExpression" && callee.computed === true ? staticString(child(callee, "property")) : null;
                if (prop !== null && WAITS.has(prop))
                    context.report({ node, messageId: "fixedWait", data: { name: prop } });
            },
            ImportDeclaration(node) {
                const spec = staticString(child(node, "source"));
                if (spec !== null && TIMER_MODULES.has(spec))
                    context.report({ node, messageId: "fixedWait", data: { name: spec } });
            },
        };
    },
};
const SECRET_KEY = /(^pw$|^pin$|pass(word|wd|phrase)?|pwd|secret|token|api[_-]?key|private[_-]?key|client[_-]?secret|credential|bearer)$/i;
const SECRET_PATTERNS = [
    /\b[sr]k_live_[0-9A-Za-z]{8,}/,
    /\bgh[pousr]_[A-Za-z0-9]{20,}/,
    /\bgithub_pat_[A-Za-z0-9_]{20,}/,
    /\bAKIA[0-9A-Z]{16}\b/,
    /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/,
    /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
    /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
    /\bAIza[0-9A-Za-z_-]{30,}/,
];
function keyName(node) {
    if (!node)
        return null;
    if (node.type === "Identifier")
        return node.name;
    if (node.type === "MemberExpression")
        return memberName(node);
    return staticString(node);
}
const noSecretLiterals = {
    meta: {
        type: "problem",
        docs: { description: "Sensitive data only as `secret:` references; no secret in the repository." },
        messages: {
            secretKey: "`{{key}}` holds a literal: use a `secret:NAME` reference resolved by the kit's secret provider.",
            secretPattern: "This looks like a real secret (a key or token): remove it and use a `secret:NAME` reference.",
        },
        schema: [],
    },
    create(context) {
        const checkPair = (keyNode, valueNode, at) => {
            const key = keyName(keyNode);
            const value = staticString(valueNode);
            if (key === null || value === null || value === "" || value.startsWith("secret:"))
                return;
            if (SECRET_KEY.test(key))
                context.report({ node: at, messageId: "secretKey", data: { key } });
        };
        const checkText = (text, at) => {
            if (text !== null && SECRET_PATTERNS.some((p) => p.test(text)))
                context.report({ node: at, messageId: "secretPattern" });
        };
        return {
            Property(node) {
                checkPair(child(node, "key"), child(node, "value"), node);
            },
            VariableDeclarator(node) {
                checkPair(child(node, "id"), child(node, "init"), node);
            },
            AssignmentExpression(node) {
                checkPair(child(node, "left"), child(node, "right"), node);
            },
            Literal(node) {
                checkText(typeof node.value === "string" ? node.value : null, node);
            },
            TemplateElement(node) {
                const cooked = node.value?.cooked;
                checkText(typeof cooked === "string" ? cooked : null, node);
            },
        };
    },
};
const IO_MODULES = new Set([
    "fs",
    "fs/promises",
    "child_process",
    "http",
    "https",
    "http2",
    "net",
    "tls",
    "dgram",
    "dns",
    "dns/promises",
    "worker_threads",
    "cluster",
    "module",
    "vm",
    "axios",
    "node-fetch",
    "undici",
    "got",
    "superagent",
    "ws",
    "execa",
    "shelljs",
    "playwright",
    "playwright-core",
]);
function ioModule(spec) {
    const s = spec.startsWith("node:") ? spec.slice(5) : spec;
    return IO_MODULES.has(s) || IO_MODULES.has(s.split("/")[0]);
}
const BROWSER_OPENERS = new Set(["launch", "launchPersistentContext", "launchServer", "connect", "connectOverCDP", "newContext", "newCDPSession", "newBrowserCDPSession"]);
const REFLECTION = new Set(["getPrototypeOf", "setPrototypeOf", "defineProperty", "defineProperties", "getOwnPropertyDescriptor", "getOwnPropertyDescriptors"]);
/** Names that reach the network or load code wherever they are used: called, aliased or read off a global. */
const IO_GLOBALS = new Set(["fetch", "XMLHttpRequest", "WebSocket", "EventSource", "createRequire"]);
const GLOBAL_OBJECTS = new Set(["globalThis", "window", "self", "global"]);
const BROWSER_TYPES = new Set(["chromium", "firefox", "webkit", "_electron", "_android"]);
const PROCESS_ESCAPES = new Set(["binding", "_linkedBinding", "dlopen", "kill"]);
const ROUTE_REWRITES = new Set(["continue", "fetch", "fallback"]);
const IN_PAGE_IO = /\b(fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon|import\s*\()/;
const EVALUATORS = new Set(["evaluate", "evaluateHandle", "addInitScript", "addScriptTag", "$eval", "$$eval", "evaluateAll"]);
const MUTATORS = new Set(["push", "pop", "shift", "unshift", "splice", "sort", "reverse", "fill", "copyWithin", "set", "delete", "clear", "add"]);
const GUARDED_ENV = /^(ROBOTESTA_|CI$|GITHUB_ACTIONS$|BUILDKITE$|GITLAB_CI$|TF_BUILD$|JENKINS_URL$|(http|https|all|ftp|socks|no)_proxy$|(HTTP|HTTPS|ALL|FTP|SOCKS|NO)_PROXY$)/;
const KIT = "@robotesta/playwright-kit";
/** Does this top-level statement load the kit (import, export-from, `import x = require`, `require`)? */
function loadsKit(stmt) {
    if (stmt.type === "ImportDeclaration" || stmt.type === "ExportNamedDeclaration" || stmt.type === "ExportAllDeclaration")
        return staticString(child(stmt, "source")) === KIT;
    if (stmt.type === "TSImportEqualsDeclaration")
        return staticString(child(child(stmt, "moduleReference") ?? stmt, "expression")) === KIT;
    if (stmt.type === "VariableDeclaration") {
        const init = child(children(stmt, "declarations")[0] ?? stmt, "init");
        const call = init?.type === "AwaitExpression" ? child(init, "argument") : init;
        if (call?.type === "CallExpression" && objectName(child(call, "callee")) === "require")
            return staticString(children(call, "arguments")[0]) === KIT;
        if (call?.type === "ImportExpression")
            return staticString(child(call, "source")) === KIT;
    }
    return false;
}
/** A statement that runs another module before the kit could (any import, export-from, require, dynamic import). */
function loadsAModule(stmt) {
    if (["ImportDeclaration", "ExportAllDeclaration", "TSImportEqualsDeclaration"].includes(stmt.type))
        return true;
    if (stmt.type === "ExportNamedDeclaration" && child(stmt, "source"))
        return true;
    // Any other statement before the kit also runs first: only a "use strict"-style directive is let through.
    return !(stmt.type === "ExpressionStatement" && typeof stmt.directive === "string");
}
/** The identifier at the root of `a.b.c` (through TypeScript wrappers), or null. */
function rootName(node) {
    let n = node;
    while (n && (n.type === "MemberExpression" || n.type === "TSAsExpression" || n.type === "TSNonNullExpression"))
        n = child(n, n.type === "MemberExpression" ? "object" : "expression");
    return n?.type === "Identifier" ? n.name : null;
}
/** `process.env.X` / `process.env["X"]` with X guarded: X; else null. */
function envName(node) {
    if (node?.type !== "MemberExpression")
        return null;
    const inner = child(node, "object");
    if (inner?.type !== "MemberExpression" || memberName(inner) !== "env" || objectName(child(inner, "object")) !== "process")
        return null;
    const name = memberName(node);
    return name !== null && GUARDED_ENV.test(name) ? name : null;
}
function objectName(node) {
    if (!node)
        return null;
    if (node.type === "Identifier")
        return node.name;
    if (node.type === "MemberExpression")
        return memberName(node);
    if (node.type === "ThisExpression")
        return "this";
    return null;
}
const kitOnlyIo = {
    meta: {
        type: "problem",
        docs: { description: "Network, file and process calls only through the kit (its fixtures, guard and providers)." },
        messages: {
            ioModule: "`{{name}}` reaches the network, the disk or a process outside the kit: use the kit's fixtures (page, request, secrets, data).",
            ioCall: "`{{name}}` opens a browser, a context or a request outside the kit's host guard: use the kit's page and request fixtures.",
            baseTest: "Import `test` from @robotesta/playwright-kit, not @playwright/test: the kit's test carries the host guard.",
            routeRewrite: "`route.{{name}}()` with a url or method override sends a different request than the page made: tests mock with route.fulfill only.",
            routeRemoval: "`{{name}}()` removes routes, the host guard's among them: tests do not remove routes.",
            recording: "`tracing.start()` records the session: the reporter decides what is recorded.",
            prototype: "`{{name}}` reaches past the kit's guards (prototypes, deletes, property definitions): not in test code.",
            policyWrite: "The `robotesta` policy is read-only: the signed file decides what a run may reach.",
            envWrite: "`process.env.{{name}}` decides the trust root or whether the run is unattended: not set or deleted in the repository.",
            envAlias: "`process.env` used as a whole (an alias, Object.assign, Reflect, defineProperty) can rewrite the run's environment: read `process.env.NAME` only.",
            privateMember: "`{{name}}` is a private member of Playwright or the kit: test, flow and screen code use the public API only.",
            configOrder: "playwright.config imports @robotesta/playwright-kit first: code imported before it runs before the kit.",
        },
        schema: [
            {
                type: "object",
                properties: { allow: { type: "array", items: { type: "string" } }, allowPrivate: { type: "array", items: { type: "string" } } },
                additionalProperties: false,
            },
        ],
    },
    create(context) {
        const allow = new Set(context.options[0]?.allow ?? []);
        // `_id` is a common field of application data (JSON from the app's API), not a private member.
        const allowPrivate = new Set(context.options[0]?.allowPrivate ?? ["_id"]);
        const report = (node, messageId, name) => {
            if (!allow.has(name))
                context.report({ node, messageId, data: { name } });
        };
        const checkSpec = (spec, at) => {
            if (spec === null)
                return;
            if (ioModule(spec))
                report(at, "ioModule", spec);
            if (spec === "@playwright/test")
                report(at, "baseTest", spec);
        };
        return {
            // playwright.config.*: the first statement that runs anything loads the kit. Covers import,
            // export-from, `import x = require()`, `require()` and `await import()`. A config passed with
            // `-c other-name.ts` is not recognised by name: the static gates hold config changes for review.
            Program(node) {
                if (!/(^|\/)playwright\.config\.[cm]?[jt]s$/.test(fileName(context).replace(/\\/g, "/")))
                    return;
                for (const stmt of children(node, "body")) {
                    if (loadsKit(stmt))
                        return;
                    if (loadsAModule(stmt)) {
                        report(stmt, "configOrder", "import order");
                        return;
                    }
                }
            },
            ImportDeclaration(node) {
                const spec = staticString(child(node, "source"));
                if (spec === "@playwright/test") {
                    if (node.importKind === "type")
                        return;
                    // `test` by name, a namespace (pw.test) or a default import all carry Playwright's unguarded test.
                    const bad = children(node, "specifiers").some((s) => s.type === "ImportNamespaceSpecifier" || s.type === "ImportDefaultSpecifier" || (s.importKind !== "type" && keyName(child(s, "imported")) === "test"));
                    if (bad)
                        report(node, "baseTest", spec);
                    return;
                }
                checkSpec(spec, node);
            },
            ExportNamedDeclaration(node) {
                if (staticString(child(node, "source")) !== "@playwright/test")
                    return;
                if (children(node, "specifiers").some((s) => keyName(child(s, "local")) === "test"))
                    report(node, "baseTest", "@playwright/test");
            },
            ExportAllDeclaration(node) {
                if (staticString(child(node, "source")) === "@playwright/test")
                    report(node, "baseTest", "@playwright/test");
            },
            ImportExpression(node) {
                const spec = staticString(child(node, "source"));
                if (spec === null)
                    report(node, "ioCall", "import(…)");
                else
                    checkSpec(spec, node);
            },
            Identifier(node) {
                const name = node.name;
                if (!IO_GLOBALS.has(name) || isObjectLiteralKey(node))
                    return;
                const parent = node.parent;
                if (parent?.type === "MemberExpression" && child(parent, "property") === node && parent.computed !== true) {
                    // globalThis.fetch, window.WebSocket; route.fetch is judged by its override below.
                    const obj = objectName(child(parent, "object"));
                    if (obj === null || !GLOBAL_OBJECTS.has(obj))
                        return;
                }
                report(node, "ioCall", name);
            },
            MemberExpression(node) {
                const prop = memberName(node);
                const obj = child(node, "object");
                if (prop !== null && prop.startsWith("_") && !allowPrivate.has(prop))
                    report(node, "privateMember", prop);
                // `process.env` itself, not `process.env.NAME`: an alias, Object.assign(process.env, …), Reflect.set(process.env, …).
                if (prop === "env" && obj?.type === "Identifier" && obj.name === "process") {
                    const parent = node.parent;
                    const readsOneName = parent?.type === "MemberExpression" && child(parent, "object") === node;
                    const destructuresForReading = parent?.type === "VariableDeclarator" && child(parent, "id")?.type === "ObjectPattern";
                    if (!readsOneName && !destructuresForReading)
                        report(node, "envAlias", "process.env");
                }
                if (obj?.type === "Identifier" && obj.name === "process" && prop !== null && PROCESS_ESCAPES.has(prop))
                    report(node, "ioCall", `process.${prop}`);
                // page.request / context.request / page.context().request: tests use the kit's `request` fixture.
                const objName = objectName(obj);
                const contextCall = obj?.type === "CallExpression" && memberName(child(obj, "callee")) === "context";
                if (prop === "request" && (objName === "page" || objName === "context" || contextCall))
                    report(node, "ioCall", contextCall ? "page.context().request" : `${objName}.request`);
                if (prop === "__proto__" || prop === "constructor")
                    report(node, "prototype", prop);
            },
            CallExpression(node) {
                const callee = child(node, "callee");
                const args = children(node, "arguments");
                if (callee?.type === "Identifier" && callee.name === "require") {
                    const spec = staticString(args[0]);
                    if (spec === null)
                        report(node, "ioCall", "require(…)");
                    else
                        checkSpec(spec, node);
                    return;
                }
                if (callee?.type !== "MemberExpression")
                    return;
                const obj = child(callee, "object");
                const name = memberName(callee);
                if (callee.computed === true && name === null && obj?.type === "Identifier" && BROWSER_TYPES.has(obj.name)) {
                    report(node, "ioCall", `${obj.name}[…]`);
                    return;
                }
                if (name === null)
                    return;
                // browser.newPage() opens a context of its own; context.newPage() stays inside the guarded context.
                const browserNewPage = name === "newPage" && obj?.type === "Identifier" && obj.name === "browser";
                if (BROWSER_OPENERS.has(name) || browserNewPage)
                    report(node, "ioCall", name);
                if (obj?.type === "Identifier" && (obj.name === "Object" || obj.name === "Reflect") && (REFLECTION.has(name) || obj.name === "Reflect")) {
                    report(node, "prototype", `${obj.name}.${name}`);
                }
                const notARoute = new Set(["request", "page", "context", "api", "apiContext", "browser"]);
                if (ROUTE_REWRITES.has(name) && args.length > 0 && !notARoute.has(objectName(obj) ?? "") && staticString(args[0]) === null) {
                    const a = args[0];
                    // Only a literal override can be read: one passed through a variable or a spread is refused.
                    const props = a.type === "ObjectExpression" ? children(a, "properties") : null;
                    const keys = props?.map((p) => (p.type === "SpreadElement" ? "…" : keyName(child(p, "key")))) ?? ["…"];
                    if (keys.includes("url") || keys.includes("method") || keys.includes("…") || keys.includes(null))
                        report(node, "routeRewrite", name);
                }
                if (name === "unroute" || name === "unrouteAll")
                    report(node, "routeRemoval", name);
                if (MUTATORS.has(name) && rootName(obj) === "robotesta")
                    report(node, "policyWrite", "robotesta");
                if (name === "start" && memberName(obj) === "tracing")
                    report(node, "recording", "tracing.start");
                if (name === "startTracing")
                    report(node, "recording", "startTracing");
                if (EVALUATORS.has(name) && args.some((a) => IN_PAGE_IO.test(staticString(a) ?? "")))
                    report(node, "ioCall", `${name}(string)`);
            },
            NewExpression(node) {
                const callee = child(node, "callee");
                const name = callee?.type === "MemberExpression" && GLOBAL_OBJECTS.has(objectName(child(callee, "object")) ?? "") ? memberName(callee) : null;
                if (name !== null && IO_GLOBALS.has(name))
                    report(node, "ioCall", name);
            },
            // `delete request._innerFetch`, `delete page.route`: removing a guard's hook.
            UnaryExpression(node) {
                if (node.operator !== "delete")
                    return;
                const arg = child(node, "argument");
                if (arg?.type === "MemberExpression")
                    report(node, "prototype", "delete");
                const env = envName(arg);
                if (env !== null)
                    report(node, "envWrite", env);
            },
            // `X.prototype.y = …`: replacing a method for every object of a class.
            AssignmentExpression(node) {
                const target = memberName(child(node, "left"));
                // config.use.proxy = …, project.use.launchOptions = …: the kit owns these.
                if (target === "proxy" || target === "launchOptions" || target === "connectOptions")
                    report(node, "prototype", `.${target} assignment`);
                const env = envName(child(node, "left"));
                if (env !== null)
                    report(node, "envWrite", env);
                if (rootName(child(node, "left")) === "robotesta")
                    report(node, "policyWrite", "robotesta");
                let left = child(node, "left");
                while (left?.type === "MemberExpression") {
                    if (memberName(left) === "prototype") {
                        report(node, "prototype", ".prototype assignment");
                        return;
                    }
                    left = child(left, "object");
                }
            },
        };
    },
};
/** Fixtures the kit owns: replacing one with test.use or test.extend steps around a guard. */
const KIT_OWNED = new Set([
    "context",
    "page",
    "request",
    "browser",
    "browserName",
    "playwright",
    "launchOptions",
    "connectOptions",
    "contextOptions",
    "serviceWorkers",
    "baseURL",
    "proxy",
    "trace",
    "video",
    "screenshot",
    "storageState",
    "robotesta",
    "robotestaGate",
    "signIn",
    "accounts",
    "secrets",
]);
const noGuardOverride = {
    meta: {
        type: "problem",
        docs: { description: "test.use and test.extend do not replace the fixtures the kit owns." },
        messages: { override: "`{{name}}` is owned by the kit (host guard, gate, recording, sign-in): it is not overridden in test code." },
        schema: [],
    },
    create(context) {
        return {
            CallExpression(node) {
                const name = memberName(child(node, "callee"));
                if (name !== "use" && name !== "extend")
                    return;
                const arg = children(node, "arguments")[0];
                if (!arg)
                    return;
                // Only a literal object can be read: `test.use(o)` hides what it overrides.
                if (arg.type !== "ObjectExpression") {
                    context.report({ node: arg, messageId: "override", data: { name: "a non-literal object" } });
                    return;
                }
                for (const p of children(arg, "properties")) {
                    if (p.type === "SpreadElement") {
                        context.report({ node: p, messageId: "override", data: { name: "…spread" } });
                        continue;
                    }
                    const key = keyName(child(p, "key"));
                    if (key !== null && (KIT_OWNED.has(key) || key.startsWith("_")))
                        context.report({ node: p, messageId: "override", data: { name: key } });
                }
            },
        };
    },
};
export const rules = {
    "locator-order": locatorOrder,
    "raw-locators-only-in-screens": rawLocatorsOnlyInScreens,
    "no-fixed-waits": noFixedWaits,
    "no-secret-literals": noSecretLiterals,
    "kit-only-io": kitOnlyIo,
    "no-guard-override": noGuardOverride,
};
