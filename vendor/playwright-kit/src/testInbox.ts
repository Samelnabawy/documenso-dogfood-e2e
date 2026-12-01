import http from "node:http";
import https from "node:https";
import tls from "node:tls";
import { initialValue, sandboxProxy } from "./envFile.js";
import { KitError, type KitErrorCode } from "./errors.js";

/**
 * The run's test inbox (U-T2-S1-43, VISION §17; email only). Robotesta gives each run its own
 * test addresses, `rt-<run>-<n>@<domain>`; a test types one into a sign-up form, then waits for
 * the email (a sign-up link, a one-time code) with `waitForEmail`.
 *
 * Available only in a Robotesta run whose inbox is on: the runner puts the read URL, the domain
 * and the run id in the run's initial environment and the run's read token in its secrets file
 * (ROBOTESTA_TEST_INBOX_URL, _DOMAIN, _RUN_ID, _TOKEN). The token reads this run's inbox and
 * nothing else. Elsewhere every call is refused with TEST_INBOX_NOT_AVAILABLE.
 *
 * The read goes through the sandbox's egress proxy (CONNECT), the run's only way out; the
 * proxy lets through the inbox host because the runner declared it for this run.
 */

/** One email as the kit hands it to a test. */
export interface TestEmail {
  messageId: string;
  to: string;
  subject: string;
  receivedAt: Date;
  /** The http(s) links found in the email (HTML links first), at most 20. */
  links: string[];
  /** The 4 to 8 digit codes found in the subject and text, at most 10. */
  codes: string[];
  bodyText: string;
}

export interface WaitForEmailOptions {
  /** Which of the run's addresses (1 to 99; default 1). */
  n?: number;
  /** Only an email whose subject contains this (any case). */
  subjectIncludes?: string;
  /** Only an email received after this time. */
  receivedAfter?: Date;
  /** How long to wait (default 60 s, at most 10 minutes). */
  timeoutMs?: number;
  /** How often to look (default 2 s, at least 500 ms). */
  intervalMs?: number;
}

export interface TestInbox {
  /** The n-th test address of this run (default 1). */
  address(n?: number): string;
  /** The oldest matching email of address n; waits for one until the timeout (TEST_INBOX_TIMEOUT). */
  waitForEmail(options?: WaitForEmailOptions): Promise<TestEmail>;
}

/** One GET of the read URL with the token; answers the status and body. Injectable for tests. */
export type InboxTransport = (url: string, token: string) => Promise<{ status: number; body: string }>;

export interface TestInboxOptions {
  transport?: InboxTransport;
  /** Reads a value of the run's initial environment (default: the kit's initialValue). */
  read?: (name: string) => string | undefined;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const RUN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DOMAIN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const TOKEN = /^rti_[0-9a-f]{64}$/;
const MAX_ADDRESS = 99;
const MAX_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 30_000;

interface InboxSettings {
  url: string;
  runId: string;
  domain: string;
  token: string;
}

function settings(read: (name: string) => string | undefined): InboxSettings {
  const url = read("ROBOTESTA_TEST_INBOX_URL") ?? "";
  const runId = (read("ROBOTESTA_TEST_INBOX_RUN_ID") ?? "").toLowerCase();
  const domain = (read("ROBOTESTA_TEST_INBOX_DOMAIN") ?? "").toLowerCase();
  const token = read("ROBOTESTA_TEST_INBOX_TOKEN") ?? "";
  let https = false;
  try {
    https = new URL(url).protocol === "https:";
  } catch {
    https = false;
  }
  if (!https || !RUN_ID.test(runId) || !DOMAIN.test(domain) || !TOKEN.test(token)) {
    throw new KitError("TEST_INBOX_NOT_AVAILABLE", "this run has no test inbox");
  }
  return { url: url.replace(/\/+$/, ""), runId, domain, token };
}

function checkAddressNumber(n: number): void {
  if (!Number.isInteger(n) || n < 1 || n > MAX_ADDRESS) throw new KitError("TEST_INBOX_ADDRESS_INVALID", `n must be 1 to ${MAX_ADDRESS}`);
}

/**
 * Opens a TLS socket to host:443 through the sandbox's proxy (CONNECT). Also the vault client's (src/vaultClient.ts).
 *
 * @param proxy the proxy URL. @param host the host to reach. @param failure the code a failure is refused with.
 * @returns the connected socket. @throws KitError `failure` (the proxy's status or a step name, never a value).
 */
export function tunnel(proxy: string, host: string, failure: KitErrorCode = "TEST_INBOX_READ_FAILED"): Promise<tls.TLSSocket> {
  const p = new URL(proxy);
  return new Promise((resolve, reject) => {
    const req = http.request({ host: p.hostname.replace(/^\[|\]$/g, ""), port: Number(p.port), method: "CONNECT", path: `${host}:443`, headers: { host: `${host}:443` }, timeout: REQUEST_TIMEOUT_MS });
    req.once("connect", (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        reject(new KitError(failure, `proxy ${res.statusCode ?? 0}`));
        return;
      }
      const secure = tls.connect({ socket, servername: host }, () => {
        secure.setTimeout(0);
        resolve(secure);
      });
      // The handshake has its own deadline (the CONNECT request's timeout does not cover it).
      secure.setTimeout(REQUEST_TIMEOUT_MS, () => secure.destroy(new KitError(failure, "tls timeout")));
      secure.once("error", () => reject(new KitError(failure, "tls")));
    });
    req.once("timeout", () => req.destroy(new KitError(failure, "timeout")));
    req.once("error", (err) => reject(err instanceof KitError ? err : new KitError(failure, "proxy")));
    req.end();
  });
}

/** The default transport: https, through the sandbox's proxy when there is one. */
const defaultTransport: InboxTransport = async (url, token) => {
  const u = new URL(url);
  const proxy = sandboxProxy();
  const socket = proxy === null ? null : await tunnel(proxy.server, u.hostname);
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        host: u.hostname,
        port: u.port === "" ? 443 : Number(u.port),
        path: `${u.pathname}${u.search}`,
        method: "GET",
        headers: { authorization: `Bearer ${token}`, accept: "application/json" },
        timeout: REQUEST_TIMEOUT_MS,
        ...(socket === null ? {} : { createConnection: () => socket }),
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (c: Buffer) => {
          size += c.length;
          if (size > MAX_BODY_BYTES) req.destroy(new KitError("TEST_INBOX_READ_FAILED", "too large"));
          else chunks.push(c);
        });
        res.once("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
        res.once("error", () => reject(new KitError("TEST_INBOX_READ_FAILED", "response")));
      },
    );
    req.once("timeout", () => req.destroy(new KitError("TEST_INBOX_READ_FAILED", "timeout")));
    req.once("error", (err) => reject(err instanceof KitError ? err : new KitError("TEST_INBOX_READ_FAILED", "request")));
    req.end();
  });
};

function toEmail(m: unknown): TestEmail | null {
  if (typeof m !== "object" || m === null) return null;
  const r = m as Record<string, unknown>;
  const strings = (v: unknown) => (Array.isArray(v) && v.every((x) => typeof x === "string") ? (v as string[]) : null);
  const links = strings(r.links);
  const codes = strings(r.codes);
  const at = typeof r.received_at === "string" ? new Date(r.received_at) : null;
  if (typeof r.message_id !== "string" || typeof r.to !== "string" || typeof r.subject !== "string" || typeof r.body_text !== "string" || !links || !codes || !at || Number.isNaN(at.getTime())) {
    return null;
  }
  return { messageId: r.message_id, to: r.to, subject: r.subject, receivedAt: at, links, codes, bodyText: r.body_text };
}

/**
 * The run's test inbox.
 *
 * @param options injectable transport, environment reader and clock (tests). @returns the inbox.
 * @throws KitError TEST_INBOX_NOT_AVAILABLE outside a run whose inbox is on (on first use, not here).
 */
export function testInbox(options: TestInboxOptions = {}): TestInbox {
  const read = options.read ?? initialValue;
  const transport = options.transport ?? defaultTransport;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  return {
    address(n = 1) {
      checkAddressNumber(n);
      const s = settings(read);
      return `rt-${s.runId.replace(/-/g, "")}-${n}@${s.domain}`;
    },
    async waitForEmail(o = {}) {
      const n = o.n ?? 1;
      checkAddressNumber(n);
      const s = settings(read);
      const timeoutMs = Math.min(Math.max(o.timeoutMs ?? 60_000, 0), MAX_TIMEOUT_MS);
      const intervalMs = Math.max(o.intervalMs ?? 2_000, 500);
      const q = new URLSearchParams({ n: String(n) });
      if (o.subjectIncludes !== undefined && o.subjectIncludes !== "") q.set("subject_includes", o.subjectIncludes.slice(0, 200));
      if (o.receivedAfter !== undefined) q.set("received_after", o.receivedAfter.toISOString());
      const url = `${s.url}/test-inbox/runs/${s.runId}/messages?${q.toString()}`;
      const deadline = now() + timeoutMs;
      for (;;) {
        const res = await transport(url, s.token);
        // Rate limited (runs on one runner share an address): wait and look again, within the same deadline.
        if (res.status === 429) {
          if (now() + intervalMs > deadline) throw new KitError("TEST_INBOX_TIMEOUT", `address ${n}`);
          await sleep(intervalMs);
          continue;
        }
        if (res.status !== 200) throw new KitError("TEST_INBOX_READ_FAILED", `status ${res.status}`);
        let parsed: unknown;
        try {
          parsed = JSON.parse(res.body);
        } catch {
          throw new KitError("TEST_INBOX_READ_FAILED", "not JSON");
        }
        const list = (parsed as { messages?: unknown } | null)?.messages;
        if (!Array.isArray(list)) throw new KitError("TEST_INBOX_READ_FAILED", "no messages");
        const first = list.map(toEmail).find((m): m is TestEmail => m !== null);
        if (first) return first;
        if (now() + intervalMs > deadline) throw new KitError("TEST_INBOX_TIMEOUT", `address ${n}`);
        await sleep(intervalMs);
      }
    },
  };
}
