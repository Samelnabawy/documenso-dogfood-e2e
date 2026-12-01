import { createHash, createHmac } from "node:crypto";
import https from "node:https";
import { initialValue, sandboxProxy } from "./envFile.js";
import { KitError } from "./errors.js";
import { tunnel } from "./testInbox.js";
const REGION = /^[a-z]{2}-[a-z]{4,12}-\d{1,2}$/;
const MAX_BODY_BYTES = 64 * 1024;
const REQUEST_TIMEOUT_MS = 30_000;
const hmac = (key, data) => createHmac("sha256", key).update(data, "utf8").digest();
const sha256 = (data) => createHash("sha256").update(data, "utf8").digest("hex");
/** The identity from the run's initial environment, or undefined when it holds no key pair. */
function environmentCredentials() {
    const accessKeyId = initialValue("AWS_ACCESS_KEY_ID") ?? "";
    const secretAccessKey = initialValue("AWS_SECRET_ACCESS_KEY") ?? "";
    if (accessKeyId === "" || secretAccessKey === "")
        return undefined;
    const sessionToken = initialValue("AWS_SESSION_TOKEN");
    return { accessKeyId, secretAccessKey, ...(sessionToken ? { sessionToken } : {}) };
}
/** The SigV4 headers of one Secrets Manager GetSecretValue call (exported for the test against AWS's own algorithm). */
export function signGetSecretValue(params) {
    const amzDate = params.now.toISOString().replace(/[:-]|\.\d{3}/g, "");
    const dateStamp = amzDate.slice(0, 8);
    const headers = {
        "content-type": "application/x-amz-json-1.1",
        host: params.host,
        "x-amz-date": amzDate,
        "x-amz-target": "secretsmanager.GetSecretValue",
    };
    if (params.credentials.sessionToken)
        headers["x-amz-security-token"] = params.credentials.sessionToken;
    const names = Object.keys(headers).sort();
    const signedHeaders = names.join(";");
    const canonical = ["POST", "/", "", names.map((h) => `${h}:${headers[h]}\n`).join(""), signedHeaders, sha256(params.body)].join("\n");
    const scope = `${dateStamp}/${params.region}/secretsmanager/aws4_request`;
    const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256(canonical)].join("\n");
    const key = hmac(hmac(hmac(hmac(`AWS4${params.credentials.secretAccessKey}`, dateStamp), params.region), "secretsmanager"), "aws4_request");
    headers.authorization = `AWS4-HMAC-SHA256 Credential=${params.credentials.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${createHmac("sha256", key).update(toSign, "utf8").digest("hex")}`;
    // The wire Host header is the connection's own.
    delete headers.host;
    return headers;
}
/** The default transport: https POST to port 443, through the sandbox's proxy when there is one. */
const defaultTransport = async (host, headers, body) => {
    const proxy = sandboxProxy();
    const socket = proxy === null ? null : await tunnel(proxy.server, host, "SECRET_PROVIDER_FAILED");
    return new Promise((resolve, reject) => {
        const req = https.request({
            host,
            port: 443,
            path: "/",
            method: "POST",
            headers: { ...headers, "content-length": String(Buffer.byteLength(body)) },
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
 * The client for one region.
 *
 * @param options the region (checked), and the injectable identity, transport and clock.
 * @returns the client; the identity is read on each call, so a client made where no identity exists fails only when a
 *   secret is asked for.
 * @throws KitError SECRET_PROVIDER_FAILED for a region that is not an AWS region (the signed file's value is checked
 *   again here); from getSecretString: AWS_CREDENTIALS_NOT_CONFIGURED (no key pair in the initial environment),
 *   SECRET_NOT_FOUND (the secret does not exist, or is scheduled for deletion), SECRET_PROVIDER_FAILED (any other
 *   refusal or failure, with the HTTP status only)
 */
export function createAwsSecretsClient(options) {
    if (!REGION.test(options.region))
        throw new KitError("SECRET_PROVIDER_FAILED", "region");
    const host = `secretsmanager.${options.region}.amazonaws.com`;
    const credentials = options.credentials ?? environmentCredentials;
    const transport = options.transport ?? defaultTransport;
    return {
        async getSecretString(secretId, name) {
            const identity = credentials();
            if (identity === undefined)
                throw new KitError("AWS_CREDENTIALS_NOT_CONFIGURED", name);
            const body = JSON.stringify({ SecretId: secretId });
            const res = await transport(host, signGetSecretValue({ host, region: options.region, body, credentials: identity, now: options.now?.() ?? new Date() }), body);
            if (res.status !== 200) {
                let code = "";
                try {
                    code = String(JSON.parse(res.body).__type ?? "").split("#").pop() ?? "";
                }
                catch {
                    code = "";
                }
                if (code === "ResourceNotFoundException" || code === "InvalidRequestException")
                    throw new KitError("SECRET_NOT_FOUND", name);
                throw new KitError("SECRET_PROVIDER_FAILED", `status ${res.status}`);
            }
            let value;
            try {
                value = JSON.parse(res.body).SecretString;
            }
            catch {
                throw new KitError("SECRET_PROVIDER_FAILED", "not JSON");
            }
            // A binary secret has no SecretString: the kit reads text only.
            if (typeof value !== "string")
                throw new KitError("SECRET_NOT_FOUND", name);
            return value;
        },
    };
}
