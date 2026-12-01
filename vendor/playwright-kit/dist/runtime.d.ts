import { type RunPolicy } from "./envFile.js";
/**
 * Called by the kit's worker fixture only. The guard keeps a private deep copy of the verified
 * policy; the returned value, the one tests receive as `robotesta`, is a separate deep-frozen
 * copy: nothing a test can reach is read by the guard.
 */
export declare function activatePolicy(verified: RunPolicy): RunPolicy;
/** Called at the end of the worker: refusals made in hooks (beforeAll/afterAll) fail the run. */
export declare function endWorker(): void;
export declare function isActivePolicy(policy: unknown): boolean;
/** Called by the kit's gate at the start of a test. A refusal made in a hook before it fails this test. */
export declare function beginTest(testId: string, baseURL: string | undefined, setup: boolean, hookType: unknown): void;
/** Called by the kit's gate at the end of a test: throws HOST_GUARD_REFUSED when anything was refused. */
export declare function endTest(): void;
