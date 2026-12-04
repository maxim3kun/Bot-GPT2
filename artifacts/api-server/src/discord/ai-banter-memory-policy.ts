export type BanterSeverity = "none" | "rude" | "severe";
export type BanterTarget = "bot" | "other" | "unclear";
export type BanterRepair = "none" | "apology" | "stop";

export interface PlayfulGrudgeState {
  status: "awaiting-apology";
}

export function shouldRememberPlayfulGrudge(
  severity: BanterSeverity,
  target: BanterTarget,
  collectiveMemoryEnabled: boolean,
): boolean {
  return collectiveMemoryEnabled && severity === "rude" && target === "bot";
}

export function shouldClearPlayfulGrudge(repair: BanterRepair): boolean {
  return repair === "apology" || repair === "stop";
}

export function parsePlayfulGrudgeState(raw: string): PlayfulGrudgeState | null {
  try {
    const parsed = JSON.parse(raw) as Partial<PlayfulGrudgeState>;
    if (parsed.status !== "awaiting-apology" || Object.keys(parsed).some((key) => key !== "status")) return null;
    return { status: "awaiting-apology" };
  } catch {
    return null;
  }
}

export function playfulGrudgePromptContext(state: PlayfulGrudgeState): string {
  return [
    "A minimal, server-local playful-banter marker is active for this author after a clear mild jab directed at the bot.",
    `Marker status: ${state.status}; the original message was not stored.`,
    "A slightly sharper, brief, nonviolent joke is acceptable only if this author teases or insults the bot again.",
    "Do not bring up this marker during useful criticism, a serious topic, or an unrelated request. Do not shame the author or invent what they said.",
    "A sincere apology or a request to stop teasing clears this marker; accept the apology or stop immediately.",
  ].join(" ");
}
