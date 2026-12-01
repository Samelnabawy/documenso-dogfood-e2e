/**
 * Host entries of `robotesta.env.yml`: an exact name (`staging.acme-shop.example`), a wildcard
 * (`*.preview.acme-shop.example`), either with an optional `:port`. No scheme, path or user info.
 *
 * Two readings of a wildcard, on purpose:
 * - on an ALLOW list (an environment's hosts, its third parties) `*.x` matches a sub-domain of
 *   `x` only, never `x` itself: the narrower reading reaches less;
 * - on the PRODUCTION list `*.x` matches `x` and every sub-domain: the wider reading refuses more.
 */
const LABEL = "(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)";
const HOST_ENTRY = new RegExp(`^(\\*\\.)?${LABEL}(?:\\.${LABEL})*(?::([1-9][0-9]{0,4}))?$`);

export interface HostEntry {
  wildcard: boolean;
  /** The name without `*.` and without the port. */
  name: string;
  port: number | null;
}

/**
 * Wildcards may not cover a whole public suffix or a shared hosting domain: `*.com`, `*.example`,
 * `*.co.uk`, `*.vercel.app` are refused (VISION §10: a preview pattern on a shared domain is
 * anchored to the project's own prefix, e.g. `*.acme-shop.vercel.app`). The list is the common
 * cases, not the whole Public Suffix List; a single-label suffix is always refused.
 */
const SHARED_SUFFIXES = new Set([
  "co.uk", "org.uk", "ac.uk", "gov.uk", "com.au", "net.au", "org.au", "co.nz", "co.jp", "ne.jp", "or.jp", "co.in", "com.br", "com.cn", "com.mx", "com.tr",
  "co.za", "com.sg", "com.hk", "com.eg", "com.sa", "co.il", "co.kr",
  "vercel.app", "netlify.app", "pages.dev", "workers.dev", "web.app", "firebaseapp.com", "github.io", "gitlab.io", "herokuapp.com", "onrender.com",
  "azurewebsites.net", "azurestaticapps.net", "cloudfront.net", "amazonaws.com", "appspot.com", "fly.dev", "railway.app", "ngrok.io", "ngrok-free.app",
]);

function wildcardTooWide(name: string): boolean {
  return !name.includes(".") || SHARED_SUFFIXES.has(name);
}

/** Parses one entry; null when it is not a valid host entry. */
export function parseHostEntry(raw: string): HostEntry | null {
  const s = raw.trim().toLowerCase();
  const m = HOST_ENTRY.exec(s);
  if (!m) return null;
  const port = m[2] ? Number(m[2]) : null;
  if (port !== null && port > 65535) return null;
  const withoutPort = port === null ? s : s.slice(0, s.lastIndexOf(":"));
  const wildcard = m[1] !== undefined;
  const name = wildcard ? withoutPort.slice(2) : withoutPort;
  if (wildcard && wildcardTooWide(name)) return null;
  return { wildcard, name, port };
}

function defaultPort(protocol: string): number | null {
  if (protocol === "http:" || protocol === "ws:") return 80;
  if (protocol === "https:" || protocol === "wss:") return 443;
  return null;
}

/** A URL's host name (lower case, no trailing dot, IPv6 brackets kept) and effective port. */
export function urlHost(url: URL): { name: string; port: number | null } {
  const name = url.hostname.toLowerCase().replace(/\.$/, "");
  const port = url.port ? Number(url.port) : defaultPort(url.protocol);
  return { name, port };
}

function nameMatches(entry: HostEntry, name: string, wideWildcard: boolean): boolean {
  if (!entry.wildcard) return name === entry.name;
  if (name.endsWith(`.${entry.name}`)) return true;
  return wideWildcard && name === entry.name;
}

/** Is this URL host on an ALLOW list (narrow wildcard; a port in the entry must match)? */
export function onAllowList(host: { name: string; port: number | null }, entries: readonly HostEntry[]): boolean {
  return entries.some((e) => nameMatches(e, host.name, false) && (e.port === null || e.port === host.port));
}

/** Is this host name on the PRODUCTION list (wide wildcard; ports ignored: production is a name)? */
function onProductionList(name: string, production: readonly HostEntry[]): boolean {
  return production.some((p) => nameMatches(p, name, true));
}

/**
 * Could an environment's host entry reach a production host? An exact entry when it is on the
 * list; a wildcard entry when the list names a host under it, or a wildcard that overlaps it.
 */
export function entryTouchesProduction(entry: HostEntry, production: readonly HostEntry[]): boolean {
  if (!entry.wildcard) return onProductionList(entry.name, production);
  return production.some((p) => {
    if (!p.wildcard) return p.name.endsWith(`.${entry.name}`);
    return p.name === entry.name || p.name.endsWith(`.${entry.name}`) || entry.name.endsWith(`.${p.name}`);
  });
}

/** Loopback names only: the local-only escape may target nothing else. */
export function isLoopbackEntry(entry: HostEntry): boolean {
  const n = entry.name;
  if (n === "localhost" || n.endsWith(".localhost")) return true;
  if (/^127\.(?:[0-9]{1,3}\.){2}[0-9]{1,3}$/.test(n)) return true;
  return false;
}
