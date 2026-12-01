export interface HostEntry {
    wildcard: boolean;
    /** The name without `*.` and without the port. */
    name: string;
    port: number | null;
}
/** Parses one entry; null when it is not a valid host entry. */
export declare function parseHostEntry(raw: string): HostEntry | null;
/** A URL's host name (lower case, no trailing dot, IPv6 brackets kept) and effective port. */
export declare function urlHost(url: URL): {
    name: string;
    port: number | null;
};
/** Is this URL host on an ALLOW list (narrow wildcard; a port in the entry must match)? */
export declare function onAllowList(host: {
    name: string;
    port: number | null;
}, entries: readonly HostEntry[]): boolean;
/**
 * Could an environment's host entry reach a production host? An exact entry when it is on the
 * list; a wildcard entry when the list names a host under it, or a wildcard that overlaps it.
 */
export declare function entryTouchesProduction(entry: HostEntry, production: readonly HostEntry[]): boolean;
/** Loopback names only: the local-only escape may target nothing else. */
export declare function isLoopbackEntry(entry: HostEntry): boolean;
