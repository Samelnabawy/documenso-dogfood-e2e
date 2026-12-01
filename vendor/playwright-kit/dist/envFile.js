import { createPublicKey, verify } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { KitError } from "./errors.js";
import { entryTouchesProduction, isLoopbackEntry, onAllowList, parseHostEntry, urlHost } from "./hosts.js";
import { parseEnvYaml } from "./envYaml.js";
import { ROBOTESTA_PUBLIC_KEY_PEM } from "./robotestaPublicKey.js";
const AWS_REGION = /^[a-z]{2}-[a-z]{4,12}-\d{1,2}$/;
const AWS_SECRET_PREFIX = /^[A-Za-z0-9/_+=.@-]{0,200}$/;
/** The name of the switch that turns on the local-only escape. Only exactly "true" turns it on. */
export const UNSIGNED_LOCAL_ESCAPE = "ROBOTESTA_KIT_UNSIGNED_LOCAL";
function parsePublicKey(raw) {
    let key;
    try {
        const text = raw.trim();
        key = text.includes("-----BEGIN")
            ? createPublicKey(text)
            : createPublicKey({ key: Buffer.from(text, "base64"), format: "der", type: "spki" });
    }
    catch {
        throw new KitError("ENV_PUBLIC_KEY_INVALID");
    }
    if (key.asymmetricKeyType !== "ed25519")
        throw new KitError("ENV_PUBLIC_KEY_INVALID", "not an Ed25519 key");
    return key;
}
function truthy(v) {
    return v !== undefined && v !== "" && v !== "0" && v.toLowerCase() !== "false";
}
/** The markers of an unattended run: any CI, GitHub Actions, or Robotesta's sandbox (lane N7 sets ROBOTESTA_SANDBOX). */
const UNATTENDED_MARKERS = ["CI", "GITHUB_ACTIONS", "ROBOTESTA_SANDBOX", "BUILDKITE", "GITLAB_CI", "TF_BUILD", "JENKINS_URL"];
/**
 * Taken when the kit is first imported (a fallback where the initial environment cannot be read).
 */
const UNATTENDED_AT_IMPORT = UNATTENDED_MARKERS.some((m) => truthy(process.env[m]));
/** The file Robotesta's sandbox writes (lane N7): its presence makes every run unattended. */
export const SANDBOX_MARKER_FILE = "/run/robotesta/sandbox";
function parseEnviron(environ) {
    const out = new Map();
    for (const entry of environ.split("\0")) {
        const eq = entry.indexOf("=");
        if (eq > 0)
            out.set(entry.slice(0, eq), entry.slice(eq + 1));
    }
    return out;
}
/**
 * The INITIAL environments of this process and of every ancestor, nearest first (Linux
 * /proc/<pid>/environ, up to and including PID 1, a container's init): what each process was
 * started with, which no edit of process.env changes. A Playwright worker is started by the runner
 * with the runner's possibly edited environment, so the ancestors count too: the runner's own
 * initial environment, and the CI agent's or the container's above it. null when /proc cannot be
 * read at all (not Linux).
 */
function initialEnvironments() {
    const out = [];
    let readAny = false;
    let pid = process.pid;
    for (let depth = 0; pid !== null && pid >= 1 && depth < 64; depth += 1) {
        try {
            out.push(parseEnviron(readFileSync(`/proc/${pid}/environ`, "latin1")));
            readAny = true;
        }
        catch {
            // another user's process, or no /proc: judged by the rest
        }
        if (pid === 1)
            break;
        let next = null;
        try {
            const m = /^PPid:\s*(\d+)/m.exec(readFileSync(`/proc/${pid}/status`, "latin1"));
            next = m ? Number(m[1]) : null;
        }
        catch {
            next = null;
        }
        pid = next;
    }
    return readAny ? out : null;
}
const INITIAL = initialEnvironments();
/**
 * A variable as the OUTERMOST process that has it was started with: repository code can only edit
 * the environment of processes it starts, which sit below, so it cannot change this value.
 */
export function initialValue(name) {
    if (!INITIAL)
        return undefined;
    for (let i = INITIAL.length - 1; i >= 0; i -= 1) {
        const v = INITIAL[i].get(name);
        if (v !== undefined)
            return v;
    }
    return undefined;
}
const PROCESS_UNATTENDED = (() => {
    if (existsSync(SANDBOX_MARKER_FILE))
        return true;
    const initial = INITIAL ? INITIAL.some((e) => UNATTENDED_MARKERS.some((m) => truthy(e.get(m)))) : false;
    // Where the initial environment cannot be read, process.env as first seen is the evidence.
    return initial || UNATTENDED_AT_IMPORT;
})();
/**
 * Robotesta's sandbox (lane N7): `ROBOTESTA_SANDBOX=1` in an initial environment, or the
 * read-only marker file `/run/robotesta/sandbox`. Neither can be set or removed from process.env.
 */
export function inSandbox() {
    if (existsSync(SANDBOX_MARKER_FILE))
        return true;
    return (INITIAL ?? []).some((e) => e.get("ROBOTESTA_SANDBOX") === "1");
}
/**
 * The sandbox's egress proxy (lane N7 sets ROBOTESTA_PROXY_SERVER=http://<proxy-ip>:3128 in the
 * container's initial environment). Read from the initial environment only; accepted only as an
 * `http://` URL whose host is an IP literal, with a port. null outside the sandbox or when unset.
 */
export function sandboxProxy() {
    if (!inSandbox())
        return null;
    const raw = initialValue("ROBOTESTA_PROXY_SERVER");
    if (raw === undefined || raw === "")
        return null;
    const m = /^http:\/\/((?:\d{1,3}\.){3}\d{1,3}|\[[0-9a-fA-F:]+\]):(\d{1,5})\/?$/.exec(raw);
    const ipv4ok = m && (!m[1].includes(".") || m[1].split(".").every((o) => Number(o) <= 255));
    const port = m ? Number(m[2]) : 0;
    if (!m || !ipv4ok || port < 1 || port > 65535)
        throw new KitError("PROXY_INVALID", "ROBOTESTA_PROXY_SERVER must be http://<ip>:<port>");
    return { server: `http://${m[1]}:${port}` };
}
/**
 * In CI or the sandbox? True when the process's initial environment or an ancestor's carries a
 * marker, the sandbox's marker file exists, the kit saw a marker when first imported, or the given
 * environment has one. Edits to process.env, and an `env` passed in, can only add to this, never
 * remove from it.
 */
export function isUnattended(env) {
    if (PROCESS_UNATTENDED)
        return true;
    if (existsSync(SANDBOX_MARKER_FILE))
        return true;
    if (UNATTENDED_MARKERS.some((m) => truthy(env[m])))
        return true;
    return UNATTENDED_MARKERS.some((m) => truthy(process.env[m]));
}
/**
 * Which key verifies the file. In CI or the sandbox: the compiled-in key only (the environment's key
 * is ignored), and none compiled in is a refusal. On a person's own machine: ROBOTESTA_ENV_PUBLIC_KEY,
 * with a visible warning, or else the compiled-in key.
 */
function verificationKey(env, warn) {
    const compiled = ROBOTESTA_PUBLIC_KEY_PEM.trim();
    if (isUnattended(env)) {
        if (compiled === "")
            throw new KitError("ROBOTESTA_KEY_NOT_BUILT_IN", "this kit build carries no Robotesta key; CI and the sandbox accept no other");
        return parsePublicKey(compiled);
    }
    const rawKey = env.ROBOTESTA_ENV_PUBLIC_KEY;
    if (rawKey !== undefined && rawKey.trim() !== "") {
        warn("ROBOTESTA KIT WARNING ROBOTESTA_ENV_PUBLIC_KEY: robotesta.env.yml is verified with a key from the environment (local runs only)");
        return parsePublicKey(rawKey);
    }
    if (compiled !== "")
        return parsePublicKey(compiled);
    throw new KitError("ENV_PUBLIC_KEY_MISSING");
}
function invalid(where) {
    throw new KitError("ENV_FILE_INVALID", where);
}
function asObj(v, where) {
    if (v === null || v === undefined || typeof v !== "object" || Array.isArray(v))
        invalid(`${where} must be a mapping`);
    return v;
}
function onlyKeys(o, allowed, where) {
    for (const k of Object.keys(o))
        if (!allowed.includes(k))
            invalid(`${where} has an unknown key`);
}
function str(v, where) {
    if (typeof v !== "string" || v.trim() === "")
        invalid(`${where} must be a text`);
    return v;
}
function optStr(v, where) {
    if (v === undefined || v === null)
        return null;
    if (typeof v === "number")
        return String(v);
    return str(v, where);
}
function optInt(v, where) {
    if (v === undefined || v === null)
        return null;
    if (typeof v !== "number" || !Number.isInteger(v) || v < 1)
        invalid(`${where} must be a positive whole number`);
    return v;
}
function hostList(v, where, required) {
    if (v === undefined || v === null) {
        if (required)
            invalid(`${where} is required`);
        return [];
    }
    if (!Array.isArray(v))
        invalid(`${where} must be a list`);
    if (required && v.length === 0)
        invalid(`${where} may not be empty`);
    return v.map((h, i) => {
        const e = typeof h === "string" ? parseHostEntry(h) : null;
        if (!e)
            invalid(`${where}[${i}] is not a host`);
        return e;
    });
}
function oneOf(v, allowed, where) {
    if (typeof v !== "string" || !allowed.includes(v))
        invalid(`${where} is not one of ${allowed.join(", ")}`);
    return v;
}
const ENV_KEYS = ["name", "kind", "hosts", "third_parties", "data", "sessions", "fallback", "tests", "window", "rate", "sign_in", "accounts", "proxy"];
/** `http://host:port` or `https://host:port` (no user info, no path): a declared proxy. */
function parseProxy(v, where) {
    if (v === undefined || v === null)
        return null;
    if (typeof v !== "string")
        invalid(`${where} must be a text`);
    let u;
    try {
        u = new URL(v);
    }
    catch {
        invalid(`${where} is not a URL`);
    }
    if ((u.protocol !== "http:" && u.protocol !== "https:") || u.username || u.password || !u.port || (u.pathname !== "/" && u.pathname !== "") || u.search || u.hash) {
        invalid(`${where} must be http(s)://host:port`);
    }
    return `${u.protocol}//${u.host}`;
}
const ROLE = /^[a-z][a-z0-9-]{0,39}$/;
function parseEnvironment(v, i, production) {
    const where = `environments[${i}]`;
    const o = asObj(v, where);
    onlyKeys(o, ENV_KEYS, where);
    const name = str(o.name, `${where}.name`);
    if (!/^[a-z][a-z0-9-]{0,39}$/.test(name))
        invalid(`${where}.name must be lower-case letters, digits and '-'`);
    const kind = oneOf(o.kind, ["test", "preview", "production-safe"], `${where}.kind`);
    const hosts = hostList(o.hosts, `${where}.hosts`, true);
    const thirdParties = hostList(o.third_parties, `${where}.third_parties`, false);
    const data = o.data === undefined || o.data === null ? null : oneOf(o.data, ["create", "lease", "reserve"], `${where}.data`);
    let sessions = null;
    if (o.sessions !== undefined && o.sessions !== null) {
        const s = asObj(o.sessions, `${where}.sessions`);
        onlyKeys(s, ["start", "max"], `${where}.sessions`);
        sessions = { start: optInt(s.start, `${where}.sessions.start`), max: optInt(s.max, `${where}.sessions.max`) };
    }
    let signIn = null;
    if (o.sign_in !== undefined && o.sign_in !== null) {
        const s = asObj(o.sign_in, `${where}.sign_in`);
        onlyKeys(s, ["method", "url"], `${where}.sign_in`);
        const method = oneOf(s.method, ["POST", "PUT", "PATCH"], `${where}.sign_in.method`);
        let url;
        try {
            url = new URL(str(s.url, `${where}.sign_in.url`));
        }
        catch {
            invalid(`${where}.sign_in.url is not an absolute URL`);
        }
        if (url.protocol !== "https:" && url.protocol !== "http:")
            invalid(`${where}.sign_in.url must be http or https`);
        if (!onAllowList(urlHost(url), hosts))
            invalid(`${where}.sign_in.url must be on the environment's hosts`);
        signIn = { method, url };
    }
    const accounts = {};
    if (o.accounts !== undefined && o.accounts !== null) {
        const a = asObj(o.accounts, `${where}.accounts`);
        for (const [role, list] of Object.entries(a)) {
            if (!ROLE.test(role))
                invalid(`${where}.accounts has an invalid role`);
            if (!Array.isArray(list) || list.length === 0)
                invalid(`${where}.accounts.${role} must be a non-empty list`);
            accounts[role] = list.map((item, k) => {
                const ao = asObj(item, `${where}.accounts.${role}[${k}]`);
                onlyKeys(ao, ["username", "password"], `${where}.accounts.${role}[${k}]`);
                const password = str(ao.password, `${where}.accounts.${role}[${k}].password`);
                // A password in the repository is a secret in the repository: names only.
                if (!password.startsWith("secret:"))
                    invalid(`${where}.accounts.${role}[${k}].password must be a secret: reference`);
                return { username: str(ao.username, `${where}.accounts.${role}[${k}].username`), password };
            });
        }
    }
    const decl = {
        name,
        kind,
        hosts,
        thirdParties,
        data,
        sessions,
        fallback: optStr(o.fallback, `${where}.fallback`),
        tests: optStr(o.tests, `${where}.tests`),
        window: optStr(o.window, `${where}.window`),
        rate: optStr(o.rate, `${where}.rate`),
        signIn,
        accounts,
        proxy: parseProxy(o.proxy, `${where}.proxy`),
    };
    // Production-safe never creates or deletes data: reserved read-only records only (VISION §10).
    if (isProductionSafe(decl, production) && decl.data !== null && decl.data !== "reserve") {
        invalid(`${where}.data must be reserve on a production-safe environment`);
    }
    return decl;
}
function isProductionSafe(env, production) {
    if (env.kind === "production-safe")
        return true;
    return [...env.hosts, ...env.thirdParties].some((h) => entryTouchesProduction(h, production));
}
/** Parses and validates the file's content (already verified). */
export function parseEnvFile(source) {
    const root = asObj(parseEnvYaml(source), "the file");
    onlyKeys(root, ["production", "environments", "secrets"], "the file");
    // The production list is mandatory (VISION §10): an empty one is a misconfiguration, not "none".
    const production = hostList(root.production, "production", true);
    if (!Array.isArray(root.environments) || root.environments.length === 0)
        invalid("environments must be a non-empty list");
    const environments = root.environments.map((e, i) => parseEnvironment(e, i, production));
    const names = new Set();
    for (const e of environments) {
        if (names.has(e.name))
            invalid("environments has a duplicate name");
        names.add(e.name);
    }
    for (const e of environments)
        if (e.fallback !== null && (!names.has(e.fallback) || e.fallback === e.name))
            invalid("a fallback names no other environment");
    const s = asObj(root.secrets, "secrets");
    onlyKeys(s, ["provider", "region", "prefix"], "secrets");
    const provider = oneOf(s.provider, ["robotesta-vault", "dotenv", "aws-secrets-manager"], "secrets.provider");
    let aws = null;
    if (provider === "aws-secrets-manager") {
        const region = str(s.region, "secrets.region");
        if (!AWS_REGION.test(region))
            invalid("secrets.region is not an AWS region");
        const prefix = s.prefix === undefined || s.prefix === null ? "" : str(s.prefix, "secrets.prefix");
        if (!AWS_SECRET_PREFIX.test(prefix))
            invalid("secrets.prefix may hold letters, digits and /_+=.@- only");
        aws = { region, prefix };
    }
    else if (s.region !== undefined || s.prefix !== undefined) {
        invalid("secrets.region and secrets.prefix belong to the aws-secrets-manager provider only");
    }
    return { production, environments, secrets: { provider, aws } };
}
/** A proxy (already `http(s)://host:port`) on `localhost`, `127.0.0.0/8` or `::1`. */
function isLoopbackProxy(proxy) {
    const name = new URL(proxy).hostname.toLowerCase();
    return name === "localhost" || name === "[::1]" || /^127\.(?:[0-9]{1,3}\.){2}[0-9]{1,3}$/.test(name);
}
/**
 * Reads and verifies robotesta.env.yml. Refuses: a missing file, a missing key, a missing or
 * invalid signature. The local-only escape (ROBOTESTA_KIT_UNSIGNED_LOCAL=true, exactly) skips the
 * signature, prints a warning on every load, is refused under CI, and limits every environment
 * to loopback hosts, so it can never reach a production-listed host (the list itself is unsigned
 * then, so the kit does not trust it).
 */
export function loadEnvFile(options) {
    const env = options.env ?? process.env;
    if (!existsSync(options.path))
        throw new KitError("ENV_FILE_MISSING", "robotesta.env.yml");
    const bytes = readFileSync(options.path);
    if (env[UNSIGNED_LOCAL_ESCAPE] === "true") {
        if (isUnattended(env))
            throw new KitError("ENV_UNSIGNED_ESCAPE_REFUSED", "CI or the sandbox");
        const file = parseEnvFile(bytes.toString("utf8"));
        for (const e of file.environments) {
            if (e.kind === "production-safe")
                throw new KitError("ENV_UNSIGNED_ESCAPE_REFUSED", `environment ${e.name} is production-safe`);
            if (![...e.hosts, ...e.thirdParties].every(isLoopbackEntry)) {
                throw new KitError("ENV_UNSIGNED_ESCAPE_REFUSED", `environment ${e.name} has a host that is not loopback`);
            }
            // An unsigned proxy could carry the run anywhere: loopback only (localhost, 127.0.0.0/8, ::1).
            if (e.proxy !== null && !isLoopbackProxy(e.proxy)) {
                throw new KitError("ENV_UNSIGNED_ESCAPE_REFUSED", `environment ${e.name} has a proxy that is not loopback`);
            }
        }
        (options.warn ?? ((line) => process.stderr.write(`${line}\n`)))(`ROBOTESTA KIT WARNING ${UNSIGNED_LOCAL_ESCAPE}: robotesta.env.yml is NOT verified; loopback hosts and proxy only`);
        return { file, unsigned: true };
    }
    const key = verificationKey(env, options.warn ?? ((line) => process.stderr.write(`${line}\n`)));
    const sigPath = options.signaturePath ?? `${options.path}.sig`;
    if (!existsSync(sigPath))
        throw new KitError("ENV_SIGNATURE_MISSING", "robotesta.env.yml.sig");
    const sigText = readFileSync(sigPath, "utf8").trim();
    const signature = Buffer.from(sigText, "base64");
    if (signature.length !== 64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(sigText))
        throw new KitError("ENV_SIGNATURE_INVALID", "not an Ed25519 signature");
    let ok = false;
    try {
        ok = verify(null, bytes, key, signature);
    }
    catch {
        ok = false;
    }
    if (!ok)
        throw new KitError("ENV_SIGNATURE_INVALID", "robotesta.env.yml does not match its signature");
    return { file: parseEnvFile(bytes.toString("utf8")), unsigned: false };
}
/** The selected environment's policy. The name comes from configuration or ROBOTESTA_ENV. */
export function selectEnvironment(loaded, name) {
    if (name === undefined || name === "")
        throw new KitError("ENVIRONMENT_NOT_SELECTED", "set ROBOTESTA_ENV");
    const e = loaded.file.environments.find((x) => x.name === name);
    if (!e)
        throw new KitError("ENVIRONMENT_UNKNOWN", name.replace(/[^a-z0-9-]/gi, "?").slice(0, 40));
    return {
        environment: e.name,
        kind: e.kind,
        productionSafe: isProductionSafe(e, loaded.file.production),
        hosts: e.hosts,
        thirdParties: e.thirdParties,
        production: loaded.file.production,
        signIn: e.signIn,
        unsigned: loaded.unsigned,
        secretsProvider: loaded.file.secrets.provider,
        secretsAws: loaded.file.secrets.aws ?? null,
        accounts: e.accounts,
        sessionsMax: e.sessions?.max ?? null,
        data: e.data,
        proxy: e.proxy,
    };
}
/** Loads, verifies and selects in one call (the fixtures and the config helper use this). */
export function loadRunPolicy(options) {
    const env = options.env ?? process.env;
    return selectEnvironment(loadEnvFile(options), options.environment ?? env.ROBOTESTA_ENV);
}
/**
 * The base URL of a run. BASE_URL may only choose among the environment's own hosts; it never
 * widens what the run reaches. Without BASE_URL: the environment's first exact host.
 */
export function resolveBaseUrl(policy, baseUrl) {
    if (baseUrl !== undefined && baseUrl !== "") {
        let url;
        try {
            url = new URL(baseUrl);
        }
        catch {
            throw new KitError("BASE_URL_NOT_DECLARED", "BASE_URL is not a URL");
        }
        if ((url.protocol !== "https:" && url.protocol !== "http:") || !onAllowList(urlHost(url), policy.hosts)) {
            throw new KitError("BASE_URL_NOT_DECLARED", `BASE_URL is not a host of environment ${policy.environment}`);
        }
        return url.origin;
    }
    const first = policy.hosts.find((h) => !h.wildcard);
    if (!first)
        throw new KitError("BASE_URL_NOT_DECLARED", `environment ${policy.environment} has only wildcard hosts: set BASE_URL`);
    const scheme = isLoopbackEntry(first) ? "http" : "https";
    return `${scheme}://${first.name}${first.port === null ? "" : `:${first.port}`}`;
}
