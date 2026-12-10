import { blockedTarget, matchingHosts } from "../lib/blocklist.js";
import { sendMessage } from "../lib/messages.js";

const UNLIST_SECONDS = 10;
const motivationPhrases = [
  "Не теряй время",
  "Ничего страшного нет, просто начни",
  "Подумай о семье",
  "А зачем ты этим занимаешься?",
  "Почему ты зашел сюда?",
  "Давай, соберись",
  "У тебя получится",
  "Я верю в тебя",
  "Ты сможешь",
  "Просто начни",
  "Попробуй начать",
  "Встань и подыши",
  "Просто открой то, что нужно сделать",
  "Что не так в этот раз?",
  "Это несерьезно",
  "Надо делать деньги",
  "Тебе нужны бабки?",
  "И как ты достигнешь чего-то?",
  "Да сколько можно?",
  "Делай, делай, делай",
  "Мой отец работал много, мать немногим меньше",
  "Мне нужно больше денег",
  "Просто закончи с этим",
  "Возьми себя в руки",
  "Сегодня именно тот день, когда ты изменишь себя",
  "Пора меняться",
  "У тебя все получится",
  "Иди работай",
  "Just Do It!",
  "Ламба сама себя не купит",
  "Не стыдно?",
  "Да, ты зашел сюда, но ты молодец. Иди работай дальше",
  "Хватит прокрастинировать",
  "Почему ты прокрастинируешь?",
  "Что не так?",
];

const messageEl = document.getElementById("message") as HTMLHeadingElement;
const siteEl = document.getElementById("site") as HTMLParagraphElement;
const actionsEl = document.getElementById("actions") as HTMLDivElement;
const countdownEl = document.getElementById("countdown") as HTMLDivElement;
const countdownTextEl = document.getElementById("countdownText") as HTMLParagraphElement;
const errorEl = document.getElementById("error") as HTMLParagraphElement;
const unlistEl = document.getElementById("unlist") as HTMLButtonElement;
const cancelEl = document.getElementById("cancel") as HTMLButtonElement;

const target = blockedTarget(location.href);
let interval: number | undefined;
let refreshTimer: number | undefined;
let pending = false;
let refreshing: Promise<string[]> | undefined;

function showError(error: unknown, kind: "refresh" | "action" = "action"): void {
  errorEl.dataset.kind = kind;
  errorEl.textContent = error instanceof Error ? error.message : String(error);
  errorEl.hidden = false;
}

function reset(): void {
  window.clearInterval(interval);
  interval = undefined;
  countdownEl.hidden = true;
  actionsEl.hidden = false;
  cancelEl.disabled = false;
  unlistEl.disabled = false;
}

function updateStatus(matches: string[]): void {
  if (!target) return;
  if (!matches.length) {
    siteEl.textContent = target.host + " is no longer blacklisted.";
    unlistEl.textContent = "Continue to site";
  } else if (matches.length > 1 || matches[0] !== target.host) {
    siteEl.textContent = "Blocked by: " + matches.join(", ");
    unlistEl.textContent = "Unlist matching sites";
  } else {
    siteEl.textContent = target.host + " is blacklisted.";
    unlistEl.textContent = "Unlist this site";
  }
}

function readMatches(): Promise<string[]> {
  if (!target) return Promise.resolve([]);
  const host = target.host;
  refreshing ??= sendMessage({ type: "get" }).then(sites => matchingHosts(sites, host))
    .finally(() => { refreshing = undefined; });
  return refreshing;
}

async function refresh(): Promise<void> {
  if (!target || pending || interval !== undefined || document.hidden) return;
  try {
    const matches = await readMatches();
    if (!pending && interval === undefined) {
      updateStatus(matches);
      if (errorEl.dataset.kind === "refresh") errorEl.hidden = true;
    }
  } catch (error) {
    if (!pending && (errorEl.hidden || errorEl.dataset.kind === "refresh")) showError(error, "refresh");
  }
}

async function finishUnlist(): Promise<void> {
  if (!target || pending) return;
  pending = true;
  cancelEl.disabled = true;
  unlistEl.disabled = true;
  countdownTextEl.textContent = "Unlisting...";
  try {
    await sendMessage({ type: "unblock" });
    location.replace(target.url);
  } catch (error) {
    reset();
    showError(error);
  } finally {
    pending = false;
  }
}

async function startCountdown(): Promise<void> {
  if (!target || interval !== undefined || pending) return;
  pending = true;
  unlistEl.disabled = true;
  errorEl.hidden = true;
  try {
    // Recheck the shared rules at the moment of the action, not the state
    // captured when this tab was originally redirected.
    const matches = matchingHosts(await sendMessage({ type: "get" }), target.host);
    updateStatus(matches);
    if (!matches.length) {
      location.replace(target.url);
      return;
    }
    actionsEl.hidden = true;
    countdownEl.hidden = false;
    const host = target.host;
    const deadline = performance.now() + UNLIST_SECONDS * 1000;
    const tick = (): void => {
      const remaining = Math.max(0, Math.ceil((deadline - performance.now()) / 1000));
      countdownTextEl.textContent = "Unlisting " + host + " in " + remaining + " s...";
      if (remaining === 0) {
        window.clearInterval(interval);
        interval = undefined;
        void finishUnlist();
      }
    };
    interval = window.setInterval(tick, 100);
    tick();
  } catch (error) {
    reset();
    showError(error);
  } finally {
    pending = false;
    if (interval === undefined) unlistEl.disabled = false;
  }
}

function stopRefresh(): void {
  window.clearInterval(refreshTimer);
  refreshTimer = undefined;
}

function scheduleRefresh(): void {
  stopRefresh();
  if (!target || document.hidden) return;
  void refresh();
  refreshTimer = window.setInterval(() => void refresh(), 2000);
}

messageEl.textContent = motivationPhrases[Math.floor(Math.random() * motivationPhrases.length)] ?? "Не теряй время";
if (!target) {
  siteEl.textContent = "No valid blocked website.";
  unlistEl.disabled = true;
} else {
  siteEl.textContent = "Checking " + target.host + "...";
  unlistEl.disabled = false;
  scheduleRefresh();
}
unlistEl.addEventListener("click", () => void startCountdown());
cancelEl.addEventListener("click", () => {
  if (!pending) { reset(); void refresh(); }
});
document.addEventListener("visibilitychange", scheduleRefresh);
window.addEventListener("focus", () => void refresh());
window.addEventListener("pagehide", () => {
  stopRefresh();
  if (!pending) reset();
});
window.addEventListener("pageshow", scheduleRefresh);
