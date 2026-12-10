import { Message } from "discord.js";

// ─────────────────────────────────────────
// MINESWEEPER
// ─────────────────────────────────────────

const NUM_EMOJIS = ["0️⃣", "1️⃣", "2️⃣", "3️⃣", "4️⃣", "5️⃣", "6️⃣", "7️⃣", "8️⃣"];

type MineDiff = "easy" | "medium" | "hard";
const MINE_CONFIGS: Record<MineDiff, { rows: number; cols: number; mines: number }> = {
  easy:   { rows: 8,  cols: 8,  mines: 10 },
  medium: { rows: 9,  cols: 9,  mines: 15 },
  hard:   { rows: 10, cols: 10, mines: 20 },
};

export function playMinesweeper(message: Message, diffArg?: string): string | null {
  const diff: MineDiff = (["easy", "medium", "hard"].includes(diffArg ?? "") ? diffArg : "medium") as MineDiff;
  const { rows, cols, mines } = MINE_CONFIGS[diff];

  const grid: boolean[][] = Array.from({ length: rows }, () => Array(cols).fill(false) as boolean[]);
  let placed = 0;
  while (placed < mines) {
    const r = Math.floor(Math.random() * rows);
    const c = Math.floor(Math.random() * cols);
    if (!grid[r][c]) { grid[r][c] = true; placed++; }
  }

  const neighbors = (r: number, c: number): number => {
    let n = 0;
    for (let dr = -1; dr <= 1; dr++)
      for (let dc = -1; dc <= 1; dc++) {
        if (dr === 0 && dc === 0) continue;
        const nr = r + dr; const nc = c + dc;
        if (nr >= 0 && nr < rows && nc >= 0 && nc < cols && grid[nr][nc]) n++;
      }
    return n;
  };

  const diffLabel: Record<MineDiff, string> = { easy: "🟢 Easy", medium: "🟡 Medium", hard: "🔴 Hard" };
  const lines: string[] = [
    `💣 **Minesweeper** — ${diffLabel[diff]} | ${rows}×${cols} — ${mines} mines`,
    `Click the spoilers to reveal the cells!\n`,
  ];

  for (let r = 0; r < rows; r++) {
    lines.push(
      Array.from({ length: cols }, (_, c) =>
        `||${grid[r][c] ? "💣" : NUM_EMOJIS[neighbors(r, c)]}||`
      ).join("")
    );
  }

  return lines.join("\n");
}
