import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

const result = await build({
  entryPoints: ["src/service-worker.ts"],
  bundle: true,
  format: "esm",
  platform: "node",
  write: false,
});
const library = await build({
  entryPoints: ["src/lib/blocklist.ts"], bundle: true, format: "esm",
  platform: "node", write: false,
});
let sequence = 0;
const load = output => import("data:text/javascript;base64," +
  Buffer.from(output.outputFiles[0].text + "\n// " + sequence++).toString("base64"));

function fakeChrome(initial = {}, initialRules = []) {
  let rules = structuredClone(initialRules);
  const storage = structuredClone(initial);
  let failUpdate = false;
  let failRemove = false;
  const id = "test-extension";
  const getURL = path => "chrome-extension://" + id + "/" + path;
  const event = { addListener() {} };
  globalThis.chrome = {
    runtime: { id, getURL, onInstalled: event, onStartup: event, onMessage: event },
    extension: { inIncognitoContext: false },
    storage: { local: {
      async get(keys) { return Object.fromEntries(keys.filter(k => Object.hasOwn(storage,k)).map(k => [k, structuredClone(storage[k])])); },
      async remove(keys) {
        if (failRemove) { failRemove = false; throw Error("cleanup failed"); }
        for (const k of keys) delete storage[k];
      },
    }},
    declarativeNetRequest: {
      RuleActionType: { REDIRECT: "redirect" },
      ResourceType: { MAIN_FRAME: "main_frame" },
      async getDynamicRules() { return structuredClone(rules); },
      async updateDynamicRules({removeRuleIds = [], addRules = []}) {
        if (failUpdate) { failUpdate = false; throw Error("DNR failed"); }
        const next = rules.filter(rule => !removeRuleIds.includes(rule.id));
        if (addRules.some(rule => next.some(old => old.id === rule.id))) throw Error("Duplicate rule ID");
        if (next.length + addRules.length > 1000) throw Error("Regex quota exceeded");
        rules = [...next, ...structuredClone(addRules)];
      },
    },
  };
  return {
    storage, get rules() { return rules; }, getURL, id,
    failUpdate() { failUpdate = true; },
    failRemove() { failRemove = true; },
  };
}

test("host normalization and domain boundaries", async () => {
  fakeChrome();
  const {normalizeHost, hostFromUrl, matchingHosts} = await load(library);
  assert.equal(normalizeHost("WWW.Example.COM."), "example.com");
  assert.equal(normalizeHost("bücher.de"), "xn--bcher-kva.de");
  assert.equal(normalizeHost("www.com"), "www.com");
  assert.equal(normalizeHost("www.www.example.com"), "example.com");
  for (const invalid of ["", "a b", "a/b", "a:80", "a@b", "-bad.com", "a..com", null, 2]) {
    assert.equal(normalizeHost(invalid), null);
  }
  assert.equal(hostFromUrl("chrome://settings"), null);
  assert.equal(hostFromUrl("https://www.example.com:8443/path"), "example.com");
  assert.deepEqual(matchingHosts(["example.com", "other.com"], "video.example.com"), ["example.com"]);
  assert.deepEqual(matchingHosts(["example.com"], "notexample.com"), []);
  assert.deepEqual(matchingHosts(["127.0.0.1"], "a.127.0.0.1"), []);
});

test("independent redirect rules and original addresses", async () => {
  const env = fakeChrome();
  const {buildRules, blockedTarget} = await load(library);
  const [rule, other] = buildRules(["example.com", "other.com"]);
  assert.deepEqual(rule.condition.requestDomains, ["example.com"]);
  assert.deepEqual(other.condition.requestDomains, ["other.com"]);
  assert.notEqual(rule.id, other.id);
  assert.equal(rule.action.redirect.regexSubstitution, env.getURL("blocked.html") + "#\\0");
  for (const url of ["https://example.com/a?x=1&y=%2B", "https://example.com/b?x=2", "http://video.example.com/path"]) {
    assert.equal(blockedTarget(env.getURL("blocked.html") + "#" + url).url, url);
  }
  assert.equal(blockedTarget(env.getURL("blocked.html") + "#javascript:alert(1)"), null);
  assert.equal(blockedTarget(env.getURL("blocked.html") + "?site=example.com").url, "https://example.com/");
  assert.deepEqual(buildRules([]), []);
});

test("legacy migration, concurrent changes and restart", async () => {
  const env = fakeChrome({blockedSites: ["example.com", null], blocked: ["https://www.old.example/path", "legacy.example/path"], lastBlockedUrls: {example: "secret"}});
  const {updateBlocklist} = await load(library);
  await Promise.all([
    updateBlocklist({type:"block", host:"one.example"}),
    updateBlocklist({type:"block", host:"two.example"}),
    updateBlocklist({type:"block", host:"video.example.com"}),
  ]);
  assert.deepEqual(await updateBlocklist({type:"get"}), ["example.com", "legacy.example", "old.example", "one.example", "two.example"]);
  assert.deepEqual(env.storage, {});
  const restarted = await load(library);
  assert.deepEqual(await restarted.updateBlocklist({type:"get"}), ["example.com", "legacy.example", "old.example", "one.example", "two.example"]);
  assert.equal(env.rules.length, 5);
});

test("failed DNR mutation is atomic and queue remains usable", async () => {
  const env = fakeChrome();
  const {updateBlocklist} = await load(library);
  await updateBlocklist({type:"block", host:"example.com"});
  env.failUpdate();
  await assert.rejects(updateBlocklist({type:"block",host:"failed.example"}), /DNR failed/);
  assert.deepEqual(await updateBlocklist({type:"get"}), ["example.com"]);
  assert.deepEqual(await updateBlocklist({type:"block",host:"next.example"}), ["example.com","next.example"]);
  await assert.rejects(updateBlocklist({type:"block",host:"bad/host"}), /Invalid/);
});

test("failed legacy cleanup retries before accepting mutation", async () => {
  const env = fakeChrome({blockedSites:["example.com"]});
  const {updateBlocklist} = await load(library);
  env.failRemove();
  await assert.rejects(updateBlocklist({type:"clear"}), /cleanup failed/);
  assert.deepEqual(await updateBlocklist({type:"clear"}), []);
  const restarted = await load(library);
  assert.deepEqual(await restarted.updateBlocklist({type:"get"}), []);
  assert.deepEqual(env.storage, {});
});

test("unlisting removes all matching rules but retains unrelated hosts", async () => {
  fakeChrome({blockedSites:["example.com","video.example.com","other.com"]});
  const {updateBlocklist} = await load(library);
  assert.deepEqual(await updateBlocklist({type:"unblock",host:"video.example.com"}), ["other.com"]);
});

test("worker rejects malformed and unauthorized messages", async () => {
  const env = fakeChrome({blockedSites:["example.com"]});
  const {handle} = await load(result);
  const popup = {id:env.id,url:env.getURL("popup.html")};
  const blocked = {id:env.id,url:env.getURL("blocked.html")+"#https://video.example.com/x"};
  await assert.rejects(handle(null,popup), /Invalid/);
  await assert.rejects(handle({type:"unknown"},popup), /Unsupported/);
  await assert.rejects(handle({type:"clear"},{id:"foreign",url:popup.url}), /Untrusted/);
  await assert.rejects(handle({type:"clear"},{id:env.id,url:"https://example.com"}), /Untrusted/);
  await assert.rejects(handle({type:"clear"},blocked), /Unsupported/);
  await assert.rejects(handle({type:"unblock"},popup), /Unsupported/);
  await assert.rejects(handle({type:"block",host:42},popup), /Invalid/);
  assert.deepEqual(await handle({type:"get"},popup), ["example.com"]);
  assert.deepEqual(await handle({type:"unblock"},blocked), []);
});

test("separate worker queues preserve simultaneous mutations of shared rules", async () => {
  fakeChrome();
  const regular = await load(library);
  const privateWorker = await load(library);
  await Promise.all([regular.updateBlocklist({type:"get"}), privateWorker.updateBlocklist({type:"get"})]);
  await Promise.all([
    regular.updateBlocklist({type:"block",host:"one.example"}),
    privateWorker.updateBlocklist({type:"block",host:"two.example"}),
  ]);
  assert.deepEqual(await regular.updateBlocklist({type:"get"}), ["one.example","two.example"]);
  await Promise.all([
    regular.updateBlocklist({type:"unblock",host:"one.example"}),
    privateWorker.updateBlocklist({type:"block",host:"three.example"}),
  ]);
  assert.deepEqual(await regular.updateBlocklist({type:"get"}), ["three.example","two.example"]);
});

test("incognito cannot race migration of the old aggregate rule", async () => {
  const env = fakeChrome({}, [{id:1, action:{redirect:{regexSubstitution:"old"}}, condition:{requestDomains:["example.com","other.com"]}}]);
  const privateWorker = await load(library);
  globalThis.chrome.extension.inIncognitoContext = true;
  await assert.rejects(privateWorker.updateBlocklist({type:"get"}), /normal window/);
  assert.equal(env.rules[0].id, 1);
  globalThis.chrome.extension.inIncognitoContext = false;
  const regular = await load(library);
  assert.deepEqual(await regular.updateBlocklist({type:"get"}), ["example.com","other.com"]);
  globalThis.chrome.extension.inIncognitoContext = true;
  assert.deepEqual(await privateWorker.updateBlocklist({type:"get"}), ["example.com","other.com"]);
});

test("same host added concurrently from separate workers occupies one rule", async () => {
  const env = fakeChrome();
  const regular = await load(library);
  const privateWorker = await load(library);
  await Promise.all([regular.updateBlocklist({type:"get"}), privateWorker.updateBlocklist({type:"get"})]);
  await Promise.all([
    regular.updateBlocklist({type:"block",host:"example.com"}),
    privateWorker.updateBlocklist({type:"block",host:"example.com"}),
  ]);
  assert.equal(env.rules.length, 1);
  assert.deepEqual(await regular.updateBlocklist({type:"get"}), ["example.com"]);
});

test("existing duplicate rules are reconciled without deleting other hosts", async () => {
  const env = fakeChrome();
  const {buildRules, updateBlocklist} = await load(library);
  const rules = buildRules(["example.com", "other.com"]);
  const duplicate = {...rules[0], id: 2};
  await chrome.declarativeNetRequest.updateDynamicRules({addRules:[...rules, duplicate]});
  assert.deepEqual(await updateBlocklist({type:"get"}), ["example.com","other.com"]);
  assert.equal(env.rules.length, 2);
  assert.equal(env.rules.filter(rule => rule.condition.requestDomains[0] === "example.com").length, 1);
});

test("colliding host hashes probe different free IDs", async () => {
  const env = fakeChrome();
  const {buildRules, hostRuleId, updateBlocklist} = await load(library);
  const host = "example.com";
  const occupied = {...buildRules(["other.com"])[0], id:hostRuleId(host)};
  await chrome.declarativeNetRequest.updateDynamicRules({addRules:[occupied]});
  assert.deepEqual(await updateBlocklist({type:"block",host}), ["example.com","other.com"]);
  assert.equal(new Set(env.rules.map(rule => rule.id)).size, 2);
});

test("oversized legacy list remains blocked, can shrink and can be cleared", async () => {
  const hosts = Array.from({length:1002}, (_, i) => "host-" + i + ".example");
  const env = fakeChrome({blockedSites:hosts});
  const normal = await load(library);
  assert.equal((await normal.updateBlocklist({type:"get"})).length, 1002);
  assert.equal(env.rules.length, 1);
  assert.equal(env.rules[0].condition.requestDomains.length, 1002);
  assert.deepEqual(env.storage, {});
  const privateWorker = await load(library);
  chrome.extension.inIncognitoContext = true;
  assert.equal((await privateWorker.updateBlocklist({type:"get"})).length, 1002);
  await assert.rejects(privateWorker.updateBlocklist({type:"unblock",host:hosts[0]}), /normal window/);
  chrome.extension.inIncognitoContext = false;
  await assert.rejects(normal.updateBlocklist({type:"block",host:"new.example"}), /1,000/);
  assert.equal((await normal.updateBlocklist({type:"unblock",host:hosts[0]})).length, 1001);
  assert.equal(env.rules.length, 1);
  assert.equal((await normal.updateBlocklist({type:"unblock",host:hosts[1]})).length, 1000);
  assert.equal(env.rules.length, 1000);
  chrome.extension.inIncognitoContext = true;
  assert.equal((await privateWorker.updateBlocklist({type:"unblock",host:hosts[2]})).length, 999);
  chrome.extension.inIncognitoContext = false;
  await normal.updateBlocklist({type:"clear"});
  assert.deepEqual(env.rules, []);
});

test("full individual rule list rejects new host without losing any sites", async () => {
  const hosts = Array.from({length:1000}, (_, i) => "host-" + i + ".example");
  const env = fakeChrome({blockedSites:hosts});
  const {updateBlocklist} = await load(library);
  assert.equal((await updateBlocklist({type:"get"})).length, 1000);
  await assert.rejects(updateBlocklist({type:"block",host:"new.example"}), /1,000/);
  assert.equal(env.rules.length, 1000);
  assert.equal((await updateBlocklist({type:"block",host:hosts[0]})).length, 1000);
});
