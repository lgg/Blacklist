export const BLOCKED_PAGE = "blocked.html";
const LEGACY_KEYS = ["blockedSites", "blocked", "lastBlockedUrls"];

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

const redirect = () => chrome.runtime.getURL(BLOCKED_PAGE) + "#\\0";

function isCurrentRule(rule: chrome.declarativeNetRequest.Rule): boolean {
  return rule.id > 1 && rule.action.redirect?.regexSubstitution === redirect() &&
    rule.condition.requestDomains?.length === 1;
}

function allocateId(used: Set<number>): number {
  let id: number;
  do {
    id = 2 + (crypto.getRandomValues(new Uint32Array(1))[0]! % 2147483645);
  } while (used.has(id));
  used.add(id);
  return id;
}

function buildRule(host: string, id: number): chrome.declarativeNetRequest.Rule {
  return {
    id,
    priority: 1,
    action: {
      type: chrome.declarativeNetRequest.RuleActionType.REDIRECT,
      redirect: { regexSubstitution: redirect() },
    },
    condition: {
      requestDomains: [host],
      regexFilter: "^https?://.*",
      resourceTypes: [chrome.declarativeNetRequest.ResourceType.MAIN_FRAME],
    },
  };
}

export function buildRules(sites: string[], used = new Set<number>()): chrome.declarativeNetRequest.Rule[] {
  return sites.map(host => buildRule(host, allocateId(used)));
}

function hostsFromRules(rules: chrome.declarativeNetRequest.Rule[]): string[] {
  return unique(rules.flatMap(rule => rule.condition.requestDomains ?? []));
}

const readRules = () => chrome.declarativeNetRequest.getDynamicRules();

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
  const rules = await readRules();
  const stored = items["blockedSites"];
  const legacy = items["blocked"];
  const hasLegacyStorage = LEGACY_KEYS.some(key => Object.hasOwn(items, key));
  const hasLegacyRules = rules.some(rule => !isCurrentRule(rule));
  if (hasLegacyStorage || hasLegacyRules) {
    // Split incognito workers share persistent DNR rules but not their JS
    // queues. Only the normal worker may perform the one-time bulk migration.
    if (chrome.extension.inIncognitoContext) {
      throw new Error("Open Blacklist in a normal window to finish upgrading the blocklist, then retry.");
    }
    if (Array.isArray(stored) || Array.isArray(legacy) || hasLegacyRules) {
      const sites = unique([
        ...(Array.isArray(stored) ? stored : hostsFromRules(rules)),
        ...(Array.isArray(legacy) ? legacy : []),
      ]);
      await chrome.declarativeNetRequest.updateDynamicRules({
        removeRuleIds: rules.map(rule => rule.id),
        addRules: buildRules(sites, new Set(rules.map(rule => rule.id))),
      });
    }
    await chrome.storage.local.remove(LEGACY_KEYS);
  }
  initialized = true;
}

type Mutation = { type: "block" | "unblock"; host: string } | { type: "clear" | "get" };

async function addHost(host: string): Promise<void> {
  for (let attempt = 0; attempt < 8; attempt++) {
    const rules = await readRules();
    if (matchingHosts(hostsFromRules(rules), host).length) return;
    const [rule] = buildRules([host], new Set(rules.map(rule => rule.id)));
    if (!rule) throw new Error("Unable to create rule.");
    try {
      // Add only this rule, never replace the whole shared list. A concurrent
      // addition in the other profile must not be overwritten.
      await chrome.declarativeNetRequest.updateDynamicRules({ addRules: [rule] });
      return;
    } catch (error) {
      const current = await readRules();
      if (matchingHosts(hostsFromRules(current), host).length) return;
      if (!current.some(existing => existing.id === rule.id)) throw error;
      // The browser rejected an ID claimed concurrently; allocate a new one.
    }
  }
  throw new Error("Could not allocate a unique browser rule ID; try again.");
}

export function updateBlocklist(message: Mutation): Promise<string[]> {
  return serialize(async () => {
    await initialize();
    if (message.type === "block") {
      const host = normalizeHost(message.host);
      if (!host) throw new Error("Invalid website hostname.");
      await addHost(host);
    } else if (message.type === "clear" || message.type === "unblock") {
      const rules = await readRules();
      const host = message.type === "unblock" ? normalizeHost(message.host) : null;
      if (message.type === "unblock" && !host) throw new Error("Invalid website hostname.");
      const removeRuleIds = rules.filter(rule => !host ||
        matchingHosts(hostsFromRules([rule]), host).length > 0).map(rule => rule.id);
      if (removeRuleIds.length) {
        await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds });
      }
    }
    return hostsFromRules(await readRules());
  });
}
