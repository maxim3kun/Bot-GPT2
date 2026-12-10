import { chooseBotColumn } from "./discord/connect4-ai.js";
import { Message, EmbedBuilder, MessageReaction, User } from "discord.js";
import { toSendable } from "./games-shared.js";

// ─────────────────────────────────────────
// CONNECT 4
// ─────────────────────────────────────────

const CONNECT4_ROWS = 6;
const CONNECT4_COLS = 7;
const CONNECT4_TOKENS = ["⚪", "🔴", "🟡"] as const;
const CONNECT4_COL_EMOJIS = ["1️⃣","2️⃣","3️⃣","4️⃣","5️⃣","6️⃣","7️⃣"] as const;

type C4Lang = "en" | "fr" | "es";

const C4_T = {
  en: {
    fieldName: "Board",
    soloTitle: "🔴 Connect4 — Solo Mode",
    pvpTitle: (p1: string, p2: string) => `🎮 Connect4 — ${p1} 🔴 vs 🟡 ${p2}`,
    soloDesc: "You play as 🔴 red. React with 1️⃣–7️⃣ to drop a token. The bot responds automatically.\nTip: `!connect4 stop` to end the game.",
    pvpDesc: (tt: string, tn: string) => `Let's go! ${tt} **${tn}** goes first — react with 1️⃣–7️⃣.\n\`!connect4 stop\` to quit.`,
    turnTitle: (tt: string, tn: string) => `🔁 Your turn, **${tn}**!`,
    turnDesc: (actor: string, col: number) => `${actor} played column **${col}**.\nReact with 1️⃣–7️⃣ to drop your token.`,
    win: (t: string, n: string) => `🏆 ${t} **${n} wins!** Congratulations!`,
    draw: "🤝 **It's a draw!** The board is full.",
    timeout: "⏱️ **Time's up!** Game ended due to inactivity.",
    bot: "🤖 **Bot**",
    footer: "Type !connect4 solo or !connect4 test to start a new game.",
  },
  fr: {
    fieldName: "Plateau",
    soloTitle: "🔴 Connect4 — Mode Solo",
    pvpTitle: (p1: string, p2: string) => `🎮 Connect4 — ${p1} 🔴 vs 🟡 ${p2}`,
    soloDesc: "Tu joues en rouge 🔴. Réagis avec 1️⃣–7️⃣ pour poser un jeton. Le bot répond automatiquement.\nAstuce : `!connect4 stop` pour terminer la partie.",
    pvpDesc: (tt: string, tn: string) => `C'est parti ! ${tt} **${tn}** commence — réagis avec 1️⃣–7️⃣.\n\`!connect4 stop\` pour quitter.`,
    turnTitle: (tt: string, tn: string) => `🔁 À ton tour, **${tn}** !`,
    turnDesc: (actor: string, col: number) => `${actor} a joué en colonne **${col}**.\nRéagis avec 1️⃣–7️⃣ pour poser ton jeton.`,
    win: (t: string, n: string) => `🏆 ${t} **${n} a gagné !** Félicitations !`,
    draw: "🤝 **Match nul !** Le plateau est plein.",
    timeout: "⏱️ **Temps écoulé !** La partie s'est terminée faute d'activité.",
    bot: "🤖 **Bot**",
    footer: "Type !connect4 solo or !connect4 test to start a new game.",
  },
  es: {
    fieldName: "Tablero",
    soloTitle: "🔴 Connect4 — Modo Solo",
    pvpTitle: (p1: string, p2: string) => `🎮 Connect4 — ${p1} 🔴 vs 🟡 ${p2}`,
    soloDesc: "Juegas con rojo 🔴. Reacciona con 1️⃣–7️⃣ para colocar una ficha. El bot responde automáticamente.\nConsejo: `!connect4 stop` para terminar la partida.",
    pvpDesc: (tt: string, tn: string) => `¡Vamos! ${tt} **${tn}** empieza — reacciona con 1️⃣–7️⃣.\n\`!connect4 stop\` para salir.`,
    turnTitle: (tt: string, tn: string) => `🔁 ¡Tu turno, **${tn}**!`,
    turnDesc: (actor: string, col: number) => `${actor} jugó en la columna **${col}**.\nReacciona con 1️⃣–7️⃣ para colocar tu ficha.`,
    win: (t: string, n: string) => `🏆 ${t} **¡${n} gana!** ¡Felicitaciones!`,
    draw: "🤝 **¡Empate!** El tablero está lleno.",
    timeout: "⏱️ **¡Tiempo agotado!** La partida terminó por inactividad.",
    bot: "🤖 **Bot**",
    footer: "Type !connect4 solo or !connect4 test to start a new game.",
  },
} as const;

type Connect4Game = {
  board: number[][];
  mode: "solo" | "pvp";
  player1: { id: string; name: string };
  player2: { id: string; name: string } | null;
  currentTurn: 1 | 2;
  lastMove?: { col: number; byBot: boolean };
  lang: C4Lang;
};

const activeConnect4Games = new Map<string, Connect4Game>();

function renderConnect4Board(board: number[][]): string {
  const header = CONNECT4_COL_EMOJIS.join(" ");
  const body = board.map((row) => row.map((cell) => CONNECT4_TOKENS[cell]).join(" ")).join("\n");
  return `\`\`\`\n${header}\n${body}\n\`\`\``;
}

function getDropRow(board: number[][], col: number): number {
  for (let row = CONNECT4_ROWS - 1; row >= 0; row--) {
    if (board[row][col] === 0) return row;
  }
  return -1;
}

function isBoardFull(board: number[][]): boolean {
  return board[0].every((cell) => cell !== 0);
}

function checkConnect4(board: number[][], token: number): boolean {
  for (let row = 0; row < CONNECT4_ROWS; row++) {
    for (let col = 0; col < CONNECT4_COLS; col++) {
      if (board[row][col] !== token) continue;
      const directions = [{ dr: 0, dc: 1 }, { dr: 1, dc: 0 }, { dr: 1, dc: 1 }, { dr: 1, dc: -1 }];
      for (const { dr, dc } of directions) {
        let count = 0;
        for (let step = 0; step < 4; step++) {
          const r = row + dr * step, c = col + dc * step;
          if (r < 0 || r >= CONNECT4_ROWS || c < 0 || c >= CONNECT4_COLS) break;
          if (board[r][c] !== token) break;
          count++;
        }
        if (count === 4) return true;
      }
    }
  }
  return false;
}

function buildConnect4Embed(game: Connect4Game, status?: string): EmbedBuilder {
  const t = C4_T[game.lang];
  const p1 = game.player1.name;
  const p2name = game.player2?.name ?? "Bot";
  const isSolo = game.mode === "solo";
  const turnToken = game.currentTurn === 1 ? "🔴" : "🟡";
  const turnName = game.currentTurn === 1 ? p1 : p2name;

  let title: string;
  let description: string;
  let color: number;

  if (status) {
    title = status.trim();
    description = isSolo
      ? `🔴 **${p1}** vs 🤖 **Bot**`
      : `🔴 **${p1}** vs 🟡 **${p2name}**`;
    color = 0x95a5a6;
  } else if (game.lastMove) {
    const { col, byBot } = game.lastMove;
    const prevToken = game.currentTurn === 2 ? "🔴" : "🟡";
    const prevName = game.currentTurn === 2 ? p1 : p2name;
    const actor = byBot ? t.bot : `${prevToken} **${prevName}**`;
    title = t.turnTitle(turnToken, turnName);
    description = t.turnDesc(actor, col + 1);
    color = game.currentTurn === 1 ? 0xe74c3c : 0xf1c40f;
  } else {
    title = isSolo ? t.soloTitle : t.pvpTitle(p1, p2name);
    description = isSolo ? t.soloDesc : t.pvpDesc(turnToken, turnName);
    color = 0xf39c12;
  }

  const footerText = isSolo ? t.footer : `🔴 ${p1} vs 🟡 ${p2name}`;

  return new EmbedBuilder()
    .setTitle(title)
    .setDescription(description)
    .addFields({ name: t.fieldName, value: renderConnect4Board(game.board), inline: false })
    .setColor(color)
    .setFooter({ text: footerText });
}

export async function playConnect4(message: Message, args: string[]): Promise<void> {
  const channel = toSendable(message.channel);
  if (!channel) return;

  const tokens = args.map((a) => a.toLowerCase().trim()).filter(Boolean);

  // ── Language detection (fr / es / en default) ─────────────────────────────
  const lang: C4Lang = tokens.includes("fr") ? "fr" : tokens.includes("es") ? "es" : "en";
  const keywords = tokens.filter((t) => t !== "fr" && t !== "es" && t !== "en");

  const active = activeConnect4Games.get(channel.id);

  // ── Stop ──────────────────────────────────────────────────────────────────
  if (keywords.includes("stop")) {
    if (!active) {
      await channel.send("🤷 No Connect4 game in progress here. Start one with `!connect4 solo` or `!connect4 test`.");
      return;
    }
    activeConnect4Games.delete(channel.id);
    await channel.send("⛔ Connect4 game stopped. Start again anytime with `!connect4 test`!");
    return;
  }

  if (active) {
    await channel.send("⚠️ A Connect4 game is already running here! Use `!connect4 stop` to end it.");
    return;
  }

  // ── Determine mode & players ──────────────────────────────────────────────
  const mention = keywords.includes("solo") ? undefined : message.mentions.users.first();
  let player2: { id: string; name: string } | null = null;
  let mode: "solo" | "pvp" = "solo";

  if (mention) {
    if (mention.bot) {
      await channel.send("❌ You can't challenge a bot! Use `!connect4 solo` or `!connect4 test` to play against me.");
      return;
    }
    if (mention.id === message.author.id) {
      await channel.send("❌ You can't challenge yourself!");
      return;
    }
    mode = "pvp";
    const member = (message as Message).guild?.members.cache.get(mention.id);
    player2 = { id: mention.id, name: member?.displayName ?? mention.username };
  }

  const authorMember = (message as Message).guild?.members.cache.get(message.author.id);
  const player1 = { id: message.author.id, name: authorMember?.displayName ?? message.author.username };

  const board: number[][] = Array.from({ length: CONNECT4_ROWS }, () => Array(CONNECT4_COLS).fill(0));
  const game: Connect4Game = { board, mode, player1, player2, currentTurn: 1, lang };
  activeConnect4Games.set(channel.id, game);

  // ── Send initial game message ──────────────────────────────────────────────
  const gameMsg = await (channel as { send: (opts: unknown) => Promise<Message> }).send({
    embeds: [buildConnect4Embed(game)],
  });

  // Add number reactions (small delay to avoid rate limit)
  for (const emoji of CONNECT4_COL_EMOJIS) {
    await gameMsg.react(emoji).catch(() => null);
    await new Promise((r) => setTimeout(r, 250));
  }

  // ── Reaction collector ─────────────────────────────────────────────────────
  const collector = (gameMsg as unknown as {
    createReactionCollector: (opts: {
      filter: (r: MessageReaction, u: User) => boolean;
      time: number;
    }) => {
      on: {
        (event: "collect", cb: (r: MessageReaction, u: User) => void): void;
        (event: "end", cb: (collected: unknown, reason: string) => void): void;
      };
      stop: (reason?: string) => void;
    };
  }).createReactionCollector({
    filter: (reaction: MessageReaction, user: User) => {
      if (user.bot) return false;
      return (CONNECT4_COL_EMOJIS as readonly string[]).includes(reaction.emoji.name ?? "");
    },
    time: 10 * 60 * 1000,
  });

  const doMove = async (colIndex: number, userId: string): Promise<"continue" | "end"> => {
    const g = activeConnect4Games.get(channel.id);
    if (!g) return "end";

    const expectedId = g.currentTurn === 1 ? g.player1.id : g.player2?.id ?? null;
    if (expectedId !== null && userId !== expectedId) return "continue";

    const row = getDropRow(g.board, colIndex);
    if (row === -1) return "continue";

    const token = g.currentTurn;
    g.board[row][colIndex] = token;
    g.lastMove = { col: colIndex, byBot: userId === "bot" };

    if (checkConnect4(g.board, token)) {
      const winnerName = token === 1 ? g.player1.name : (g.player2?.name ?? "Bot");
      const winnerToken = token === 1 ? "🔴" : "🟡";
      await gameMsg
        .edit({ embeds: [buildConnect4Embed(g, C4_T[g.lang].win(winnerToken, winnerName))] })
        .catch(() => null);
      activeConnect4Games.delete(channel.id);
      collector.stop("win");
      return "end";
    }

    if (isBoardFull(g.board)) {
      await gameMsg
        .edit({ embeds: [buildConnect4Embed(g, C4_T[g.lang].draw)] })
        .catch(() => null);
      activeConnect4Games.delete(channel.id);
      collector.stop("draw");
      return "end";
    }

    g.currentTurn = g.currentTurn === 1 ? 2 : 1;
    return "continue";
  };

  collector.on("collect", async (reaction: MessageReaction, user: User) => {
    const g = activeConnect4Games.get(channel.id);
    if (!g) { collector.stop(); return; }

    const emojiName = reaction.emoji.name ?? "";
    const colIndex = (CONNECT4_COL_EMOJIS as readonly string[]).indexOf(emojiName);
    if (colIndex === -1) return;

    await (reaction.users as unknown as { remove: (id: string) => Promise<void> })
      .remove(user.id)
      .catch(() => null);

    const expectedId = g.currentTurn === 1 ? g.player1.id : g.player2?.id ?? null;
    if (expectedId !== null && user.id !== expectedId) return;

    const result = await doMove(colIndex, user.id);
    if (result === "end") return;

    const g2 = activeConnect4Games.get(channel.id);
    if (!g2) return;

    await gameMsg.edit({ embeds: [buildConnect4Embed(g2)] }).catch(() => null);

    // Bot turn in solo mode
    if (g2.mode === "solo" && g2.currentTurn === 2) {
      await new Promise((r) => setTimeout(r, 800));
      const botCol = chooseBotColumn(g2.board);
      if (botCol === -1) return;
      const botResult = await doMove(botCol, "bot");
      if (botResult === "end") return;
      const g3 = activeConnect4Games.get(channel.id);
      if (g3) await gameMsg.edit({ embeds: [buildConnect4Embed(g3)] }).catch(() => null);
    }
  });

  collector.on("end", async (_collected, reason) => {
    if (reason === "time") {
      const g = activeConnect4Games.get(channel.id);
      if (g) {
        activeConnect4Games.delete(channel.id);
        await gameMsg
          .edit({ embeds: [buildConnect4Embed(g, C4_T[g.lang].timeout)] })
          .catch(() => null);
      }
    }
  });
}
