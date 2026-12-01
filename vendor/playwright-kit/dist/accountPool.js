import { KitError } from "./errors.js";
/**
 * The account pool (VISION §10 "Data and accounts"). Each Playwright worker leases its own
 * account per role, so parallel tests never share a session:
 * - **provided** accounts (the admin's, declared in robotesta.env.yml) go to workers by their
 *   parallel index: worker i holds account i, so no two worker processes ever pick the same one
 *   without having to talk to each other; more workers than accounts is refused (POOL_EXHAUSTED);
 * - **created** accounts are named `rt-<run>-w<worker>-<n>`, made through the given callback and
 *   removed on release (Robotesta creating them is switch 9, not the kit).
 */
const RUN_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const ROLE = /^[a-z][a-z0-9-]{0,39}$/;
/** `rt-<run>-w<worker>-<n>`: the name of the n-th record a worker creates in a run. */
export function runRecordName(run, worker, n) {
    if (!RUN_ID.test(run))
        throw new KitError("RUN_ID_INVALID");
    if (!Number.isInteger(worker) || worker < 0 || !Number.isInteger(n) || n < 1)
        throw new KitError("RUN_ID_INVALID", "worker or n");
    return `rt-${run}-w${worker}-${n}`;
}
export class AccountPool {
    options;
    inUse = new Set();
    counters = new Map();
    constructor(options) {
        this.options = options;
        if (!RUN_ID.test(options.run))
            throw new KitError("RUN_ID_INVALID");
    }
    /** Leases one account of `role` for `worker` (Playwright's `parallelIndex`). */
    async lease(role, worker) {
        if (!ROLE.test(role))
            throw new KitError("ROLE_INVALID");
        if (!Number.isInteger(worker) || worker < 0)
            throw new KitError("POOL_EXHAUSTED", "worker index");
        const provided = this.options.provided?.[role];
        if (provided) {
            const declared = provided[worker];
            if (!declared)
                throw new KitError("POOL_EXHAUSTED", `role ${role} has ${provided.length} account(s) for worker ${worker}`);
            const key = `${role}#${worker}`;
            if (this.inUse.has(key))
                throw new KitError("POOL_ACCOUNT_IN_USE", `role ${role} worker ${worker}`);
            this.inUse.add(key);
            const account = { id: `${role}-${worker}`, role, username: declared.username, password: declared.password, created: false };
            return this.makeLease(key, account, async () => undefined);
        }
        const source = this.options.create;
        if (!source)
            throw new KitError("POOL_ROLE_UNKNOWN", role);
        let name;
        if (this.options.nextName) {
            name = this.options.nextName(worker);
        }
        else {
            const n = (this.counters.get(worker) ?? 0) + 1;
            this.counters.set(worker, n);
            name = runRecordName(this.options.run, worker, n);
        }
        const made = await source.create(name, role);
        const account = { id: name, role, username: made.username, password: made.password, created: true };
        this.inUse.add(name);
        return this.makeLease(name, account, () => source.remove(account));
    }
    makeLease(key, account, onRelease) {
        let released = false;
        return {
            account,
            release: async () => {
                if (released)
                    throw new KitError("LEASE_ALREADY_RELEASED", account.id);
                released = true;
                this.inUse.delete(key);
                await onRelease();
            },
        };
    }
}
