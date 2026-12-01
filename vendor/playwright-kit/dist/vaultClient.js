import https from "node:https";
import { initialValue, sandboxProxy } from "./envFile.js";
import { KitError } from "./errors.js";
import { tunnel } from "./testInbox.js";
const VAULT_URL_PATH = /^\/(?:.*\/)?kit-vault\/runs\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
const TOKEN = /^rtv_[0-9a-f]{64}$/;
const MAX_BODY_BYTES = 64 * 1024;
const REQUEST_TIMEOUT_MS = 30_000;
function settings(read) {
    const raw = (read("ROBOTESTA_VAULT_URL") ?? "").replace(/\/+$/, "");
    const token = read("ROBOTESTA_VAULT_TOKEN") ?? "";
    let runId = null;
    try {
        const u = new URL(raw);
        const m = VAULT_URL_PATH.exec(u.pathname);
        if (u.protocol === "https:" && u.port === "" && u.username === "" && u.password === "" && u.search === "" && u.hash === "" && m)
            runId = m[1];
    }
    catch {
        runId = null;
    }
    if (runId === null || !TOKEN.test(token))
        throw new KitError("VAULT_CLIENT_NOT_CONFIGURED", "this run has no Robotesta vault");
    return { url: raw, runId, token };
}
/** The default transport: https POST, through the sandbox's proxy when there is one. */
const defaultTransport = async (url, headers, body) => {
    const u = new URL(url);
    const proxy = sandboxProxy();
    const socket = proxy === null ? null : await tunnel(proxy.server, u.hostname, "SECRET_PROVIDER_FAILED");
    return new Promise((resolve, reject) => {
        const req = https.request({
            host: u.hostname,
            port: u.port === "" ? 443 : Number(u.port),
            path: `${u.pathname}${u.search}`,
            method: "POST",
            headers: { ...headers, "content-type": "application/json", accept: "application/json", "content-length": String(Buffer.byteLength(body)) },
            timeout: REQUEST_TIMEOUT_MS,
            ...(socket === null ? {} : { createConnection: () => socket }),
        }, (res) => {
            const chunks = [];
            let size = 0;
            res.on("data", (c) => {
                size += c.length;
                if (size > MAX_BODY_BYTES)
                    req.destroy(new KitError("SECRET_PROVIDER_FAILED", "too large"));
                else
                    chunks.push(c);
            });
            res.once("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
            res.once("error", () => reject(new KitError("SECRET_PROVIDER_FAILED", "response")));
        });
        req.once("timeout", () => req.destroy(new KitError("SECRET_PROVIDER_FAILED", "timeout")));
        req.once("error", (err) => reject(err instanceof KitError ? err : new KitError("SECRET_PROVIDER_FAILED", "request")));
        req.end(body);
    });
};
/**
 * Robotesta's vault client for this run.
 *
 * @param options injectable transport and environment reader (tests). @returns the client; its settings are read on
 *   each fetch, so a client made outside a run only fails when a secret is asked for.
 * @throws (from fetchSecret) KitError VAULT_CLIENT_NOT_CONFIGURED outside a run with a vault; SECRET_PROVIDER_FAILED
 *   for another run's id or a refused read (with its HTTP status, never a value); SECRET_NOT_FOUND for 404.
 */
export function createRobotestaVaultClient(options = {}) {
    const read = options.read ?? initialValue;
    const transport = options.transport ?? defaultTransport;
    // Per client (one per worker) a value is asked for once: the read's rate limit is per source address, and every run
    // on one runner host shares it. The one-time code changes every 30 seconds and is always asked for again; a refused
    // read is not kept, so a later ask tries again.
    const kept = new Map();
    const fetchOnce = async (request) => {
        const s = settings(read);
        // The run the provider names must be this run (the token reads nothing else anyway).
        if (request.run.toLowerCase() !== s.runId)
            throw new KitError("SECRET_PROVIDER_FAILED", "another run");
        const res = await transport(`${s.url}/secret`, { authorization: `Bearer ${s.token}` }, JSON.stringify({ name: request.name, account: request.account }));
        if (res.status === 404)
            throw new KitError("SECRET_NOT_FOUND", request.name);
        if (res.status !== 200)
            throw new KitError("SECRET_PROVIDER_FAILED", `status ${res.status}`);
        let parsed;
        try {
            parsed = JSON.parse(res.body);
        }
        catch {
            throw new KitError("SECRET_PROVIDER_FAILED", "not JSON");
        }
        const r = parsed;
        if (r === null || r.name !== request.name || typeof r.value !== "string")
            throw new KitError("SECRET_PROVIDER_FAILED", "answer");
        return r.value;
    };
    return {
        fetchSecret(request) {
            if (request.name === "ROBOTESTA_TEST_TOTP_CODE")
                return fetchOnce(request);
            const key = JSON.stringify([request.run.toLowerCase(), request.account, request.name]);
            const hit = kept.get(key);
            if (hit)
                return hit;
            const asked = fetchOnce(request);
            kept.set(key, asked);
            asked.catch(() => kept.delete(key));
            return asked;
        },
    };
}
/**
 * The client a Robotesta run uses by default: Robotesta's, when the run's environment names a vault
 * (ROBOTESTA_VAULT_URL); undefined elsewhere (the provider then refuses with VAULT_CLIENT_NOT_CONFIGURED).
 *
 * @param read the environment reader (default: the kit's initialValue). @returns the client or undefined.
 */
export function robotestaVaultClientForRun(read = initialValue) {
    return (read("ROBOTESTA_VAULT_URL") ?? "") === "" ? undefined : createRobotestaVaultClient({ read });
}
