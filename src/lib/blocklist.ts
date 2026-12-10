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
const MAX_HOST_RULES = 1000;
const OVERFLOW_RULE_ID = 1;
const MAX_RULE_ID = 2147483647;

function isRedirectRule(rule: chrome.declarativeNetRequest.Rule): boolean {
  return rule.action.redirect?.regexSubstitution === redirect() &&
    rule.condition.regexFilter === "^https?://.*" &&
    rule.condition.resourceTypes?.length === 1 &&
    rule.condition.resourceTypes[0] === chrome.declarativeNetRequest.ResourceType.MAIN_FRAME;
}

function isCurrentRule(rule: chrome.declarativeNetRequest.Rule): boolean {
  return rule.id > OVERFLOW_RULE_ID && isRedirectRule(rule) &&
    rule.condition.requestDomains?.length === 1;
}

function isOverflowRule(rule: chrome.declarativeNetRequest.Rule): boolean {
  return rule.id === OVERFLOW_RULE_ID && isRedirectRule(rule) &&
    (rule.condition.requestDomains?.length ?? 0) > MAX_HOST_RULES;
}

export function hostRuleId(host: string): number {
  let hash = 2166136261;
  for (const char of host) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return 2 + ((hash >>> 0) % (MAX_RULE_ID - 1));
}

function allocateId(host: string, used: Set<number>): number {
  let id = hostRuleId(host);
  while (used.has(id)) id = id === MAX_RULE_ID ? 2 : id + 1;
  used.add(id);
  return id;
}

function buildRule(hosts: string[], id: number): chrome.declarativeNetRequest.Rule {
  return {
    id,
    priority: 1,
    action: {
      type: chrome.declarativeNetRequest.RuleActionType.REDIRECT,
      redirect: { regexSubstitution: redirect() },
    },
    condition: {
      requestDomains: hosts,
      regexFilter: "^https?://.*",
      resourceTypes: [chrome.declarativeNetRequest.ResourceType.MAIN_FRAME],
    },
  };
}

export function buildRules(sites: string[], used = new Set<number>()): chrome.declarativeNetRequest.Rule[] {
  return sites.map(host => buildRule([host], allocateId(host, used)));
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

async function replaceLegacyRules(rules: chrome.declarativeNetRequest.Rule[], sites: string[]): Promise<void> {
  // Preserve oversized lists as one redirect rule until the user removes
  // enough hosts for independent rules. Only the normal worker edits this list.
  const addRules = sites.length > MAX_HOST_RULES
    ? [buildRule(sites, OVERFLOW_RULE_ID)]
    : buildRules(sites);
  await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: rules.map(rule => rule.id),
    addRules,
  });
}

async function initialize(): Promise<void> {
  if (initialized) return;
  const items = await chrome.storage.local.get(LEGACY_KEYS);
  const rules = await readRules();
  const stored = items["blockedSites"];
  const legacy = items["blocked"];
  const hasLegacyStorage = LEGACY_KEYS.some(key => Object.hasOwn(items, key));
  const hasLegacyRules = rules.some(rule => !isCurrentRule(rule) && !isOverflowRule(rule));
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
      await replaceLegacyRules(rules, sites);
    }
    await chrome.storage.local.remove(LEGACY_KEYS);
  }
  initialized = true;
}

type Mutation = { type: "block" | "unblock"; host: string } | { type: "clear" | "get" };

async function readDistinctRules(): Promise<chrome.declarativeNetRequest.Rule[]> {
  const rules = await readRules();
  const seen = new Set<string>();
  const duplicates: number[] = [];
  for (const rule of [...rules].sort((a, b) => a.id - b.id)) {
    if (!isCurrentRule(rule)) continue;
    const host = normalizeHost(rule.condition.requestDomains?.[0]);
    if (!host) continue;
    if (seen.has(host)) duplicates.push(rule.id);
    else seen.add(host);
  }
  if (!duplicates.length) return rules;
  // Older releases assigned random IDs. Keep the lowest ID for each host
  // and remove redundant rules, including a duplicate caused by a hash collision race.
  await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: duplicates });
  return readRules();
}

function capacityError(): Error {
  return new Error("Blacklist supports 1,000 independent host rules. Unlist a website before adding another.");
}

async function addHost(host: string): Promise<void> {
  for (let attempt = 0; attempt < 8; attempt++) {
    const rules = await readDistinctRules();
    if (matchingHosts(hostsFromRules(rules), host).length) return;
    if (rules.some(isOverflowRule) || rules.length >= MAX_HOST_RULES) throw capacityError();
    const [rule] = buildRules([host], new Set(rules.map(rule => rule.id)));
    if (!rule) throw new Error("Unable to create rule.");
    try {
      // The same host normally has the same ID in both workers. Chrome
      // rejects a duplicate ID atomically; different hosts never replace one another.
      await chrome.declarativeNetRequest.updateDynamicRules({ addRules: [rule] });
      await readDistinctRules();
      return;
    } catch (error) {
      const current = await readDistinctRules();
      if (matchingHosts(hostsFromRules(current), host).length) return;
      if (current.length >= MAX_HOST_RULES || current.some(isOverflowRule)) throw capacityError();
      if (!current.some(existing => existing.id === rule.id)) throw error;
      // A different host claimed this ID concurrently; probe the next free ID.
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
      const rules = await readDistinctRules();
      const host = message.type === "unblock" ? normalizeHost(message.host) : null;
      if (message.type === "unblock" && !host) throw new Error("Invalid website hostname.");
      if (rules.some(isOverflowRule)) {
        if (chrome.extension.inIncognitoContext) {
          throw new Error("This upgraded list exceeds 1,000 hosts. Unlist websites or clear the list in a normal window first.");
        }
        const sites = hostsFromRules(rules);
        const matches = new Set(host ? matchingHosts(sites, host) : sites);
        if (matches.size) await replaceLegacyRules(rules, sites.filter(site => !matches.has(site)));
      } else {
        const removeRuleIds = rules.filter(rule => !host ||
          matchingHosts(hostsFromRules([rule]), host).length > 0).map(rule => rule.id);
        if (removeRuleIds.length) {
          await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds });
        }
      }
    }
    return hostsFromRules(await readDistinctRules());
  });
}
