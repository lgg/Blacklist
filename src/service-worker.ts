import { BLOCKED_PAGE, blockedTarget, normalizeHost, updateBlocklist } from "./lib/blocklist.js";
import type { Ack } from "./lib/messages.js";

function initialize(): void {
  void updateBlocklist({ type: "get" }).catch(error => {
    console.error("Blacklist initialization failed:", error);
  });
}

chrome.runtime.onInstalled.addListener(initialize);
chrome.runtime.onStartup.addListener(initialize);

export async function handle(message: unknown, sender: chrome.runtime.MessageSender): Promise<string[]> {
  if (sender.id !== chrome.runtime.id || !sender.url) throw new Error("Untrusted sender.");
  const page = sender.url.split(/[?#]/, 1)[0];
  const popup = page === chrome.runtime.getURL("popup.html");
  const blocked = page === chrome.runtime.getURL(BLOCKED_PAGE);
  if (!popup && !blocked) throw new Error("Untrusted sender page.");
  if (!message || typeof message !== "object" || !("type" in message)) {
    throw new Error("Invalid message.");
  }
  switch (message.type) {
    case "get":
      return updateBlocklist({ type: "get" });
    case "block": {
      if (!popup || !("host" in message)) break;
      const host = normalizeHost(message.host);
      if (!host) throw new Error("Invalid website hostname.");
      return updateBlocklist({ type: "block", host });
    }
    case "unblock": {
      if (!blocked) break;
      const target = blockedTarget(sender.url);
      if (!target) throw new Error("Missing blocked website.");
      return updateBlocklist({ type: "unblock", host: target.host });
    }
    case "clear":
      if (popup) return updateBlocklist({ type: "clear" });
      break;
  }
  throw new Error("Unsupported message.");
}

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse: (ack: Ack) => void) => {
  handle(message, sender)
    .then(sites => sendResponse({ ok: true, sites }))
    .catch((error: unknown) => sendResponse({
      ok: false, error: error instanceof Error ? error.message : String(error),
    }));
  // Chrome requires a literal true to keep the callback channel open.
  return true;
});
