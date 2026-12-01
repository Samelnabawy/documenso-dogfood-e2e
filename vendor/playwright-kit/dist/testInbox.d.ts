import tls from "node:tls";
import { type KitErrorCode } from "./errors.js";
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
export type InboxTransport = (url: string, token: string) => Promise<{
    status: number;
    body: string;
}>;
export interface TestInboxOptions {
    transport?: InboxTransport;
    /** Reads a value of the run's initial environment (default: the kit's initialValue). */
    read?: (name: string) => string | undefined;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
}
/**
 * Opens a TLS socket to host:443 through the sandbox's proxy (CONNECT). Also the vault client's (src/vaultClient.ts).
 *
 * @param proxy the proxy URL. @param host the host to reach. @param failure the code a failure is refused with.
 * @returns the connected socket. @throws KitError `failure` (the proxy's status or a step name, never a value).
 */
export declare function tunnel(proxy: string, host: string, failure?: KitErrorCode): Promise<tls.TLSSocket>;
/**
 * The run's test inbox.
 *
 * @param options injectable transport, environment reader and clock (tests). @returns the inbox.
 * @throws KitError TEST_INBOX_NOT_AVAILABLE outside a run whose inbox is on (on first use, not here).
 */
export declare function testInbox(options?: TestInboxOptions): TestInbox;
