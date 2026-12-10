export type Message =
  | { type: "get" }
  | { type: "block"; host: string }
  | { type: "unblock" }
  | { type: "clear" };

export type Ack = { ok: true; sites: string[] } | { ok: false; error: string };

export async function sendMessage(message: Message): Promise<string[]> {
  const response: Ack | undefined = await chrome.runtime.sendMessage(message);
  if (!response?.ok) throw new Error(response?.error ?? "No response from Blacklist.");
  if (!Array.isArray(response.sites)) throw new Error("Invalid response from Blacklist.");
  return response.sites;
}
