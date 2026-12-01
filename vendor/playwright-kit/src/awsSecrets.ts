import { createHash, createHmac } from "node:crypto";
import https from "node:https";
import { initialValue, sandboxProxy } from "./envFile.js";
import { KitError } from "./errors.js";
import { tunnel } from "./testInbox.js";

/**
 * The customer's own AWS Secrets Manager as a secret source (P8-3; owner decision 5, 25 Nov 2026): the client behind the
 * `aws-secrets-manager` provider (secrets.ts). One GetSecretValue per `secret:NAME`, signed with AWS Signature V4 over
 * `node:crypto` (no AWS SDK: the kit keeps one runtime dependency), with the identity the team's own pipeline already
 * holds: AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY and, for a role, AWS_SESSION_TOKEN (what an OIDC role step or an
 * instance role leaves in the environment). It reads those three values from the run's INITIAL environment (as the
 * vault client reads its token), so repository code cannot swap the identity. The region comes from the signed file,
 * never from the environment. Robotesta is not involved: the value goes from the customer's AWS to the test.
 *
 * Errors carry the code and the secret's NAME only, never a value, a key, a token or an AWS answer's body.
 */

/** The identity that signs. */
export interface AwsCredentialsValue {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
}

/** One POST with the given headers; answers the status and body. Injectable for tests (nothing then calls AWS). */
export type AwsTransport = (host: string, headers: Record<string, string>, body: string) => Promise<{ status: number; body: string }>;

export interface AwsSecretsClientOptions {
  region: string;
  /** Default: the run's initial environment (AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, AWS_SESSION_TOKEN). */
  credentials?: () => AwsCredentialsValue | undefined;
  transport?: AwsTransport;
  now?: () => Date;
}

/** The reader the provider uses: the secret's string, or a KitError. */
export interface AwsSecretsClient {
  getSecretString(secretId: string, name: string): Promise<string>;
}

const REGION = /^[a-z]{2}-[a-z]{4,12}-\d{1,2}$/;
const MAX_BODY_BYTES = 64 * 1024;
const REQUEST_TIMEOUT_MS = 30_000;

const hmac = (key: Buffer | string, data: string): Buffer => createHmac("sha256", key).update(data, "utf8").digest();
const sha256 = (data: string): string => createHash("sha256").update(data, "utf8").digest("hex");

/** The identity from the run's initial environment, or undefined when it holds no key pair. */
function environmentCredentials(): AwsCredentialsValue | undefined {
  const accessKeyId = initialValue("AWS_ACCESS_KEY_ID") ?? "";
  const secretAccessKey = initialValue("AWS_SECRET_ACCESS_KEY") ?? "";
  if (accessKeyId === "" || secretAccessKey === "") return undefined;
  const sessionToken = initialValue("AWS_SESSION_TOKEN");
  return { accessKeyId, secretAccessKey, ...(sessionToken ? { sessionToken } : {}) };
}

/** The SigV4 headers of one Secrets Manager GetSecretValue call (exported for the test against AWS's own algorithm). */
export function signGetSecretValue(params: { host: string; region: string; body: string; credentials: AwsCredentialsValue; now: Date }): Record<string, string> {
  const amzDate = params.now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const headers: Record<string, string> = {
    "content-type": "application/x-amz-json-1.1",
    host: params.host,
    "x-amz-date": amzDate,
    "x-amz-target": "secretsmanager.GetSecretValue",
  };
  if (params.credentials.sessionToken) headers["x-amz-security-token"] = params.credentials.sessionToken;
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
const defaultTransport: AwsTransport = async (host, headers, body) => {
  const proxy = sandboxProxy();
  const socket = proxy === null ? null : await tunnel(proxy.server, host, "SECRET_PROVIDER_FAILED");
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        host,
        port: 443,
        path: "/",
        method: "POST",
        headers: { ...headers, "content-length": String(Buffer.byteLength(body)) },
        timeout: REQUEST_TIMEOUT_MS,
        ...(socket === null ? {} : { createConnection: () => socket }),
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (c: Buffer) => {
          size += c.length;
          if (size > MAX_BODY_BYTES) req.destroy(new KitError("SECRET_PROVIDER_FAILED", "too large"));
          else chunks.push(c);
        });
        res.once("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
        res.once("error", () => reject(new KitError("SECRET_PROVIDER_FAILED", "response")));
      },
    );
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
export function createAwsSecretsClient(options: AwsSecretsClientOptions): AwsSecretsClient {
  if (!REGION.test(options.region)) throw new KitError("SECRET_PROVIDER_FAILED", "region");
  const host = `secretsmanager.${options.region}.amazonaws.com`;
  const credentials = options.credentials ?? environmentCredentials;
  const transport = options.transport ?? defaultTransport;
  return {
    async getSecretString(secretId, name) {
      const identity = credentials();
      if (identity === undefined) throw new KitError("AWS_CREDENTIALS_NOT_CONFIGURED", name);
      const body = JSON.stringify({ SecretId: secretId });
      const res = await transport(host, signGetSecretValue({ host, region: options.region, body, credentials: identity, now: options.now?.() ?? new Date() }), body);
      if (res.status !== 200) {
        let code = "";
        try {
          code = String((JSON.parse(res.body) as { __type?: unknown }).__type ?? "").split("#").pop() ?? "";
        } catch {
          code = "";
        }
        if (code === "ResourceNotFoundException" || code === "InvalidRequestException") throw new KitError("SECRET_NOT_FOUND", name);
        throw new KitError("SECRET_PROVIDER_FAILED", `status ${res.status}`);
      }
      let value: unknown;
      try {
        value = (JSON.parse(res.body) as { SecretString?: unknown }).SecretString;
      } catch {
        throw new KitError("SECRET_PROVIDER_FAILED", "not JSON");
      }
      // A binary secret has no SecretString: the kit reads text only.
      if (typeof value !== "string") throw new KitError("SECRET_NOT_FOUND", name);
      return value;
    },
  };
}
