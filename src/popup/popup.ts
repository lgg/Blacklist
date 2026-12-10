import { hostFromUrl, matchingHosts } from "../lib/blocklist.js";
import { sendMessage } from "../lib/messages.js";

const siteEl = document.getElementById("site") as HTMLParagraphElement;
const primaryEl = document.getElementById("primary") as HTMLButtonElement;
const noteEl = document.getElementById("note") as HTMLParagraphElement;
const clearEl = document.getElementById("clear") as HTMLButtonElement;

function showError(error: unknown): void {
  noteEl.textContent = error instanceof Error ? error.message : String(error);
  noteEl.hidden = false;
}

function busy(value: boolean): void {
  primaryEl.disabled = value;
  clearEl.disabled = value;
}

async function render(): Promise<void> {
  primaryEl.hidden = true;
  siteEl.hidden = true;
  noteEl.hidden = true;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const sites = await sendMessage({ type: "get" });
  clearEl.hidden = sites.length === 0;
  const host = hostFromUrl(tab?.url);
  if (!tab || !host) {
    noteEl.textContent = "This page can't be blacklisted.";
    noteEl.hidden = false;
    return;
  }
  siteEl.textContent = "Current site: " + host;
  siteEl.hidden = false;
  const blocked = matchingHosts(sites, host).length > 0;
  primaryEl.textContent = blocked ? "Open blocked page" : "Blacklist this site";
  primaryEl.hidden = false;
  primaryEl.onclick = () => {
    void run(async () => {
      if (!blocked) await sendMessage({ type: "block", host });
      if (tab.id !== undefined) await chrome.tabs.reload(tab.id);
      window.close();
    });
  };
}

async function run(operation: () => Promise<void>): Promise<void> {
  busy(true);
  try {
    await operation();
  } catch (error) {
    showError(error);
  } finally {
    busy(false);
  }
}

clearEl.addEventListener("click", () => {
  if (!window.confirm("Remove every website from the blacklist?")) return;
  void run(async () => {
    await sendMessage({ type: "clear" });
    await render();
  });
});

void run(render);
