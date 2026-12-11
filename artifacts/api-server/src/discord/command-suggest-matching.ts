import { COMMANDS, type CommandEntry } from "./command-suggest-catalog.js";

// ── Fuzzy matching ────────────────────────────────────────────────────────────

function normalizeCmd(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]/g, "");
}

function levenshtein(a: string, b: string): number {
  const m = a.length, n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, (_, i) =>
    Array.from({ length: n + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)),
  );
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i]![j] = a[i - 1] === b[j - 1]
        ? dp[i - 1]![j - 1]!
        : 1 + Math.min(dp[i - 1]![j]!, dp[i]![j - 1]!, dp[i - 1]![j - 1]!);
    }
  }
  return dp[m]![n]!;
}

export function findClosestCommand(input: string): CommandEntry | null {
  const n = normalizeCmd(input);
  if (!n || n.length < 2) return null;

  let best: { entry: CommandEntry; score: number } | null = null;

  for (const entry of COMMANDS) {
    const names    = [entry.cmd, ...(entry.aliases ?? [])].map(normalizeCmd);
    const shortest = Math.min(...names.map(nm => nm.length));

    if (n.length > shortest * 2 + 1) continue;
    if (names.some(nm => nm === n)) return entry;

    const minDist = Math.min(...names.map(nm => levenshtein(n, nm)));
    const maxLen  = Math.max(n.length, shortest);
    const prefixBoost = names.some((nm) => nm.startsWith(n)) ? 0.12 : 0;
    const score   = 1 - minDist / maxLen + prefixBoost;

    const lenClose = Math.abs(n.length - shortest) <= 2;
    if ((score >= 0.60 || (minDist <= 2 && lenClose)) && (!best || score > best.score)) {
      best = { entry, score };
    }
  }

  return best?.entry ?? null;
}
