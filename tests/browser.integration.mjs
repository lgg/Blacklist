import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

async function until(fn, description, timeout = 15000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try {
      const result = await fn();
      if (result) return result;
    } catch (error) {
      last = error;
    }
    await sleep(100);
  }
  throw new Error("Timed out: " + description + (last ? " (" + last.message + ")" : ""));
}

function connect(child) {
  const input = child.stdio[3];
  const output = child.stdio[4];
  let sequence = 0;
  let buffer = "";
  const pending = new Map();
  function fail(error) {
    for (const item of pending.values()) {
      clearTimeout(item.timer);
      item.reject(error);
    }
    pending.clear();
  }
  input.on("error", fail);
  output.on("error", fail);
  output.on("end", () => fail(Error("Chromium debugging pipe closed")));
  output.setEncoding("utf8");
  output.on("data", chunk => {
    buffer += chunk;
    let separator;
    while ((separator = buffer.indexOf("\0")) !== -1) {
      const data = JSON.parse(buffer.slice(0, separator));
      buffer = buffer.slice(separator + 1);
      const item = pending.get(data.id);
      if (!item) continue;
      pending.delete(data.id);
      clearTimeout(item.timer);
      if (data.error) item.reject(Error(data.error.message));
      else item.resolve(data.result);
    }
  });
  const call = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(Error("CDP timeout: " + method));
    }, 15000);
    pending.set(id, {resolve, reject, timer});
    input.write(JSON.stringify({id, method, params, ...(sessionId ? {sessionId} : {})}) + "\0");
  });
  return {call, close: () => { input.end(); output.destroy(); }};
}

test("real Chromium: redirects, cancellation, countdown, cross-tab state and incognito", {timeout: 180000}, async t => {
  const executable = process.env.CHROMIUM || "chromium";
  const extension = resolve("build");
  const profile = await mkdtemp(join(tmpdir(), "blacklist-browser-"));
  const server = createServer((req, res) => {
    res.writeHead(200, {"Content-Type":"text/html", "Cache-Control":"no-store"});
    res.end("<!doctype html><title>Fixture</title><p>Local test website</p>");
  });
  await new Promise((ok, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", ok);
  });
  const port = server.address().port;
  const child = spawn(executable, [
    "--headless=new", "--no-sandbox", "--disable-dev-shm-usage",
    "--no-first-run", "--no-default-browser-check", "--disable-background-networking",
    "--no-proxy-server", "--remote-debugging-pipe", "--enable-unsafe-extension-debugging",
    "--user-data-dir=" + profile,
    "--host-resolver-rules=MAP *.test 127.0.0.1",
    "about:blank",
  ], {stdio:["ignore","ignore","pipe","pipe","pipe"]});
  let stderr = "";
  let launchError;
  child.on("error", error => { launchError = error; });
  child.stderr.on("data", data => { stderr = (stderr + data).slice(-6000); });
  let cdp;
  t.after(async () => {
    if (cdp) {
      try { await cdp.call("Browser.close"); } catch { /* Browser may have exited already. */ }
      cdp.close();
    }
    if (child.exitCode === null && !launchError) {
      const exited = new Promise(ok => child.once("exit", ok));
      child.kill("SIGTERM");
      await Promise.race([exited, sleep(3000)]);
      if (child.exitCode === null && child.signalCode === null) { child.kill("SIGKILL"); await exited; }
    }
    server.closeAllConnections();
    await new Promise(ok => server.close(ok));
    await rm(profile, {recursive:true,force:true,maxRetries:5,retryDelay:100});
  });

  cdp = connect(child);
  try {
    await cdp.call("Browser.getVersion");
  } catch (error) {
    throw Error("Chromium failed to start: " + (launchError?.message ?? error.message) + "\n" + stderr);
  }
  const {id} = await cdp.call("Extensions.loadUnpacked", {path:extension});
  const call = cdp.call;
  const targets = async () => (await call("Target.getTargets")).targetInfos;

  async function attach(targetId) {
    const {sessionId} = await call("Target.attachToTarget", {targetId, flatten:true});
    const send = (method, params) => call(method, params, sessionId);
    const evaluate = async expression => {
      const result = await send("Runtime.evaluate", {
        expression, awaitPromise:true, returnByValue:true, userGesture:true,
      });
      if (result.exceptionDetails) {
        throw Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
      }
      return result.result.value;
    };
    return {targetId, send, evaluate};
  }

  async function open(url = "about:blank") {
    const {targetId} = await call("Target.createTarget", {url});
    return attach(targetId);
  }

  async function navigate(page, url, expected) {
    await page.send("Page.navigate", {url});
    await until(async () => {
      const href = await page.evaluate("location.href");
      return expected(href) && await page.evaluate("document.readyState === 'complete'");
    }, "navigation to " + url);
  }

  const manager = await open("chrome://extensions/");
  await until(async () => manager.evaluate(
    "new Promise(resolve => chrome.developerPrivate.getExtensionsInfo({includeDisabled:true,includeTerminated:true}, items => resolve(items.some(item => item.id === " + JSON.stringify(id) + "))))"
  ), "loaded Blacklist extension");
  const root = "chrome-extension://" + id + "/";
  const popup = await open(root + "popup.html");
  await until(() => popup.evaluate("document.readyState === 'complete' && !!chrome.runtime.id"), "popup ready");
  const message = (page, value) => page.evaluate("chrome.runtime.sendMessage(" + JSON.stringify(value) + ")");
  const setBlock = async (page, host) => {
    const ack = await message(page, {type:"block",host});
    assert.equal(ack.ok, true, JSON.stringify(ack));
    return ack.sites;
  };
  const host = "example.test";
  const a = "http://" + host + ":" + port + "/a?x=1&y=%2B";
  const b = "http://sub." + host + ":" + port + "/b?x=2";
  const blocked = href => href.startsWith(root + "blocked.html#");
  const click = (page, selector) => page.evaluate("document.querySelector(" + JSON.stringify(selector) + ").click()");
  const text = (page, selector) => page.evaluate("document.querySelector(" + JSON.stringify(selector) + ").textContent");
  const visible = (page, selector) => page.evaluate("!document.querySelector(" + JSON.stringify(selector) + ").hidden");

  const first = await open();
  await navigate(first, a, href => href === a);
  const {targetId: popupId} = await call("Target.createTarget", {url:"about:blank", background:true});
  const actualPopup = await attach(popupId);
  await call("Target.activateTarget", {targetId:first.targetId});
  await navigate(actualPopup, root + "popup.html", href => href === root + "popup.html");
  await until(async () => (await text(actualPopup,"#primary")) === "Blacklist this site" &&
    await visible(actualPopup,"#primary"), "toolbar popup sees active website");
  await click(actualPopup,"#primary");
  await until(async () => blocked(await first.evaluate("location.href")), "popup button blocks and reloads active tab");
  assert.deepEqual((await message(popup,{type:"get"})).sites,[host]);
  const second = await open();
  await until(async () => blocked(await first.evaluate("location.href")), "first tab blocked");
  await navigate(second, b, blocked);
  assert.equal(await first.evaluate("location.hash.slice(1)"), a);
  assert.equal(await second.evaluate("location.hash.slice(1)"), b);
  await call("Target.activateTarget", {targetId:second.targetId});
  await until(async () => (await text(second,"#site")).includes(host), "blocked page hostname");
  // Inject a temporary messaging failure only in this page, not in the
  // service worker or the actual browser rules.
  await second.evaluate("globalThis.originalBlacklistMessage = chrome.runtime.sendMessage.bind(chrome.runtime); chrome.runtime.sendMessage = (...args) => args[0]?.type === 'get' ? Promise.reject(new Error('Temporary refresh failure')) : originalBlacklistMessage(...args); window.dispatchEvent(new Event('focus')); true");
  await until(async () => await visible(second,"#error") && (await text(second,"#error")).includes("Temporary refresh failure"),"temporary refresh error displayed");
  await second.evaluate("chrome.runtime.sendMessage = originalBlacklistMessage; window.dispatchEvent(new Event('focus')); true");
  await until(async () => !await visible(second,"#error"),"successful refresh clears old error");
  await click(second,"#unlist");
  await until(() => visible(second,"#countdown"), "countdown appears");
  await click(second,"#cancel");
  assert.equal(await visible(second,"#countdown"), false);
  assert.deepEqual((await message(popup,{type:"get"})).sites,[host]);
  const start = performance.now();
  await click(second,"#unlist");
  await until(() => visible(second,"#countdown"), "second countdown appears");
  await sleep(1200);
  assert.equal(await second.evaluate("location.href.startsWith(" + JSON.stringify(root) + ")"), true);
  await until(async () => await second.evaluate("location.href") === b, "unlist returns to exact subdomain URL", 20000);
  assert.ok(performance.now() - start >= 10000, "unlisting must wait ten seconds");
  assert.deepEqual((await message(popup,{type:"get"})).sites,[]);
  await call("Target.activateTarget", {targetId:first.targetId});
  await until(async () => (await text(first,"#unlist")) === "Continue to site", "other tab reflects unlisting");
  await setBlock(popup, host);
  await until(async () => (await text(first,"#unlist")) === "Unlist this site", "other tab reflects reblocking");
  await click(first,"#unlist");
  await until(() => visible(first,"#countdown"), "reblocked page requires a new countdown");
  await click(first,"#cancel");

  await call("Target.activateTarget", {targetId:manager.targetId});
  await manager.evaluate("new Promise((resolve,reject) => chrome.developerPrivate.updateExtensionConfiguration({extensionId:" +
    JSON.stringify(id) + ",incognitoAccess:true}, () => chrome.runtime.lastError ? reject(Error(chrome.runtime.lastError.message)) : resolve(true)))");
  await until(async () => manager.evaluate("new Promise(resolve => chrome.developerPrivate.getExtensionsInfo({includeDisabled:true,includeTerminated:true}, items => resolve(items.some(item => item.id === " + JSON.stringify(id) + " && item.state === 'ENABLED' && item.incognitoAccess.isActive))))"), "incognito permission enabled");
  const regular = await open();
  await until(async () => {
    // Toggling incognito access unloads/reloads the extension. A navigation
    // attempted during that interval can commit a permanent error document.
    if (!await regular.evaluate("location.href === " + JSON.stringify(root + "popup.html") + " && !!globalThis.chrome?.runtime?.id")) {
      await regular.send("Page.navigate", {url:root + "popup.html"});
      await sleep(250);
    }
    if (!await regular.evaluate("!!globalThis.chrome?.runtime?.id")) return false;
    return (await message(regular,{type:"get"})).ok;
  }, "extension reloaded with incognito enabled", 30000);
  await regular.evaluate("chrome.windows.create({incognito:true,url:" + JSON.stringify(a) + "})");
  const privateTarget = await until(async () => (await targets()).find(x =>
    x.type === "page" && x.url === root + "blocked.html#" + a &&
    x.targetId !== first.targetId && x.targetId !== second.targetId), "incognito block page");
  const privatePage = await attach(privateTarget.targetId);
  assert.equal(await privatePage.evaluate("chrome.extension.inIncognitoContext"), true);
  assert.deepEqual((await message(privatePage,{type:"get"})).sites,[host]);
  await call("Target.activateTarget", {targetId:privatePage.targetId});
  await click(privatePage,"#unlist");
  await until(() => visible(privatePage,"#countdown"), "incognito countdown");
  await setBlock(regular,"other.test");
  await until(async () => await privatePage.evaluate("location.href") === a, "incognito unlisting", 20000);
  assert.deepEqual((await message(regular,{type:"get"})).sites,["other.test"]);
  const clear = await message(regular,{type:"clear"});
  assert.equal(clear.ok,true);
  assert.deepEqual(clear.sites,[]);

  // Exercise the real browser quota and the representation used during
  // upgrades of lists that do not fit into independent regex rules.
  const large = [host, ...Array.from({length:1000}, (_, i) => "old-" + i + ".test")];
  const aggregate = {
    id:1, priority:1,
    action:{type:"redirect",redirect:{regexSubstitution:root+"blocked.html#\\0"}},
    condition:{requestDomains:large,regexFilter:"^https?://.*",resourceTypes:["main_frame"]},
  };
  await regular.evaluate("chrome.declarativeNetRequest.updateDynamicRules(" +
    JSON.stringify({addRules:[aggregate]}) + ")");
  assert.equal((await message(regular,{type:"get"})).sites.length,1001);
  const oldTab = await open();
  await navigate(oldTab,a,blocked);
  const tooLarge = await message(regular,{type:"block",host:"new.test"});
  assert.equal(tooLarge.ok,false);
  assert.match(tooLarge.error,/1,000/);
  const shrunk = await message(oldTab,{type:"unblock"});
  assert.equal(shrunk.ok,true, JSON.stringify(shrunk));
  assert.equal(shrunk.sites.length,1000);
  assert.equal(await regular.evaluate("chrome.declarativeNetRequest.getDynamicRules().then(rules => rules.length)"),1000);
  await navigate(oldTab,a,href=>href===a);
  assert.deepEqual((await message(regular,{type:"clear"})).sites,[]);
});
