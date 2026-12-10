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
let pending = false;
let alreadyUnlisted = false;

function showError(error: unknown): void {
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

function startCountdown(): void {
  if (!target || interval !== undefined || pending) return;
  if (alreadyUnlisted) {
    location.replace(target.url);
    return;
  }
  errorEl.hidden = true;
  actionsEl.hidden = true;
  countdownEl.hidden = false;
  const deadline = performance.now() + UNLIST_SECONDS * 1000;
  const tick = (): void => {
    const remaining = Math.max(0, Math.ceil((deadline - performance.now()) / 1000));
    countdownTextEl.textContent = "Unlisting " + target.host + " in " + remaining + " s...";
    if (remaining === 0) {
      window.clearInterval(interval);
      interval = undefined;
      void finishUnlist();
    }
  };
  interval = window.setInterval(tick, 100);
  tick();
}

async function render(): Promise<void> {
  messageEl.textContent = motivationPhrases[Math.floor(Math.random() * motivationPhrases.length)] ?? "Не теряй время";
  if (!target) {
    siteEl.textContent = "No valid blocked website.";
    unlistEl.disabled = true;
    return;
  }
  siteEl.textContent = target.host + " is blacklisted.";
  unlistEl.disabled = true;
  try {
    const matches = matchingHosts(await sendMessage({ type: "get" }), target.host);
    alreadyUnlisted = matches.length === 0;
    if (alreadyUnlisted) {
      siteEl.textContent = target.host + " is no longer blacklisted.";
      unlistEl.textContent = "Continue to site";
    } else if (matches.length > 1 || matches[0] !== target.host) {
      siteEl.textContent = "Blocked by: " + matches.join(", ");
      unlistEl.textContent = "Unlist matching sites";
    }
  } catch (error) {
    showError(error);
  } finally {
    unlistEl.disabled = false;
  }
}

unlistEl.addEventListener("click", startCountdown);
cancelEl.addEventListener("click", () => { if (!pending) reset(); });
window.addEventListener("pagehide", () => window.clearInterval(interval));
void render();
