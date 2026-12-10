export const BLOCKED_PAGE = "blocked.html";
const LEGACY_KEYS = ["blockedSites", "blocked", "lastBlockedUrls"];
const RULE_ID = 1;

export function normalizeHost(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const input = value.trim();
  if (!input || /[\s/@?#\\%]/.test(input)) return null;
  if (input.includes(":") && !/^\[[\da-f:.]+\]$/i.test(input)) return null;
  try {
    const host = new URL("https://" + input).hostname.toLowerCase();
    if (host.startsWith("[")) return host;
    const canonical = host.replace(/\.$/, "");
    const normalized = canonical.replace(/^(?:www\.)+(?=[^.]+\.)/, "");
    if (normalized.length > 253 || !normalized.split(".").every(
      label => /^[a-z0-9](?:[a-z0-9_-]{0,61}[a-z0-9])?$/i.test(label),
    )) return null;
    return normalized;
  } catch {
    return null;
  }
}

export function hostFromUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:"
      ? normalizeHost(url.hostname) : null;
  } catch {
    return null;
  }
}

export function matchingHosts(sites: readonly string[], host: string): string[] {
  return sites.filter(site => host === site ||
    (!site.startsWith("[") && !/^\d+(?:\.\d+){3}$/.test(site) &&
      host.endsWith("." + site)));
}

function legacyHost(value: unknown): string | null {
  const direct = hostFromUrl(value) ?? normalizeHost(value);
  if (direct || typeof value !== "string" || value.includes("://")) return direct;
  const hostname = value.trim().split("/", 1)[0];
  return normalizeHost(hostname);
}

function unique(values: unknown[]): string[] {
  return [...new Set(values.map(legacyHost)
    .filter((host): host is string => host !== null))].sort();
}

export function blockedTarget(pageUrl: string): { host: string; url: string } | null {
  try {
    const page = new URL(pageUrl);
    const original = page.hash.slice(1);
    const originalHost = hostFromUrl(original);
    if (originalHost) return { host: originalHost, url: new URL(original).href };
    // Existing block pages from versions before 2.0.2 contain only a host.
    const host = normalizeHost(page.searchParams.get("site"));
    return host ? { host, url: "https://" + host + "/" } : null;
  } catch {
    return null;
  }
}

export function buildRules(sites: string[]): chrome.declarativeNetRequest.Rule[] {
  if (!sites.length) return [];
  return [{
    id: RULE_ID,
    priority: 1,
    action: {
      type: chrome.declarativeNetRequest.RuleActionType.REDIRECT,
      redirect: { regexSubstitution: chrome.runtime.getURL(BLOCKED_PAGE) + "#\\0" },
    },
    condition: {
      requestDomains: sites,
      regexFilter: "^https?://.*",
      resourceTypes: [chrome.declarativeNetRequest.ResourceType.MAIN_FRAME],
    },
  }];
}

function hostsFromRules(rules: chrome.declarativeNetRequest.Rule[]): string[] {
  return unique(rules.flatMap(rule => rule.condition.requestDomains ?? []));
}

async function replaceRules(
  previous: chrome.declarativeNetRequest.Rule[], sites: string[],
): Promise<void> {
  // DNR applies the removals and additions atomically. No second persistent
  // blocklist is written, so a failed update leaves the previous list intact.
  await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: previous.map(rule => rule.id),
    addRules: buildRules(sites),
  });
}

let initialized = false;
let tail: Promise<unknown> = Promise.resolve();

function serialize<T>(operation: () => Promise<T>): Promise<T> {
  const result = tail.then(operation);
  tail = result.then(() => undefined, () => undefined);
  return result;
}

async function initialize(): Promise<void> {
  if (initialized) return;
  const items = await chrome.storage.local.get(LEGACY_KEYS);
  const rules = await chrome.declarativeNetRequest.getDynamicRules();
  const stored = items["blockedSites"];
  const legacy = items["blocked"];
  const oldRules = rules.some(rule =>
    rule.action.redirect?.regexSubstitution !== chrome.runtime.getURL(BLOCKED_PAGE) + "#\\0");
  if (Array.isArray(stored) || Array.isArray(legacy) || oldRules) {
    // MV3 storage was authoritative before this release; recover old rules
    // only when the old storage list is missing.
    const sites = unique([
      ...(Array.isArray(stored) ? stored : hostsFromRules(rules)),
      ...(Array.isArray(legacy) ? legacy : []),
    ]);
    await replaceRules(rules, sites);
  }
  // Cleanup must succeed before mutations are accepted, otherwise a restart
  // could resurrect entries from the old storage.
  if (LEGACY_KEYS.some(key => Object.hasOwn(items, key))) {
    await chrome.storage.local.remove(LEGACY_KEYS);
  }
  initialized = true;
}

type Mutation = { type: "block" | "unblock"; host: string } | { type: "clear" | "get" };

export function updateBlocklist(message: Mutation): Promise<string[]> {
  return serialize(async () => {
    await initialize();
    const rules = await chrome.declarativeNetRequest.getDynamicRules();
    const current = hostsFromRules(rules);
    let next = current;
    switch (message.type) {
      case "get": return current;
      case "clear": next = []; break;
      case "block": {
        const host = normalizeHost(message.host);
        if (!host) throw new Error("Invalid website hostname.");
        if (!matchingHosts(current, host).length) next = unique([...current, host]);
        break;
      }
      case "unblock": {
        const host = normalizeHost(message.host);
        if (!host) throw new Error("Invalid website hostname.");
        const matches = new Set(matchingHosts(current, host));
        next = current.filter(site => !matches.has(site));
        break;
      }
    }
    if (next.length !== current.length || next.some((site, i) => site !== current[i])) {
      await replaceRules(rules, next);
    }
    return next;
  });
}
