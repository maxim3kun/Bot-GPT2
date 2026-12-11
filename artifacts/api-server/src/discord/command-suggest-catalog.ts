// ── Command registry ──────────────────────────────────────────────────────────

export interface CommandEntry {
  cmd: string;
  aliases?: string[];
  emoji: string;
  desc: string;
}

export const COMMANDS: CommandEntry[] = [
  { cmd: "hello",         aliases: ["bonjour", "salut", "hi"],          emoji: "👋",  desc: "Send a greeting" },
  { cmd: "say",                                                          emoji: "💬",  desc: "Repeat a message" },
  { cmd: "compliment",                                                   emoji: "✨",  desc: "Random compliment" },
  { cmd: "joke",                                                         emoji: "😂",  desc: "Random joke" },
  { cmd: "encouragement", aliases: ["cheer"],                            emoji: "💪",  desc: "Word of encouragement" },
  { cmd: "hug",                                                          emoji: "🤗",  desc: "Virtual hug" },
  { cmd: "8ball",                                                        emoji: "🎱",  desc: "Magic 8-ball" },
  { cmd: "dice",          aliases: ["roll"],                             emoji: "🎲",  desc: "Roll a die" },
  { cmd: "conspiracy",                                                   emoji: "🕵️", desc: "AI conspiracy theory" },
  { cmd: "minesweeper",   aliases: ["mine"],                             emoji: "💣",  desc: "Minesweeper game" },
  { cmd: "geo",                                                          emoji: "🌍",  desc: "GeoGuessr game" },
  { cmd: "trivia",                                                       emoji: "🧠",  desc: "General knowledge quiz" },
  { cmd: "guessnumber",   aliases: ["guess"],                            emoji: "🔢",  desc: "Guess the number" },
  { cmd: "connect4",                                                     emoji: "🔴",  desc: "Connect 4 game" },
  { cmd: "music",                                                        emoji: "🎵",  desc: "Generate a song (Suno AI)" },
  { cmd: "credits",                                                      emoji: "✨",  desc: "Project credits" },
  { cmd: "balance",                                                      emoji: "💰",  desc: "Suno credits remaining" },
  { cmd: "radio",         aliases: ["r"],                                emoji: "📻",  desc: "Play a live radio station" },
  { cmd: "youtube",       aliases: ["yt", "y", "yb"],                   emoji: "▶️",  desc: "Play a YouTube video" },
  { cmd: "skip",                                                         emoji: "⏭️",  desc: "Skip current track" },
  { cmd: "voteskip",      aliases: ["vs"],                               emoji: "🗳️",  desc: "Vote to skip current track" },
  { cmd: "queue",         aliases: ["q"],                                emoji: "📋",  desc: "View the play queue" },
  { cmd: "np",                                                           emoji: "🎶",  desc: "Now playing" },
  { cmd: "join",                                                         emoji: "🎤",  desc: "Join your voice channel" },
  { cmd: "leave",                                                        emoji: "🚪",  desc: "Leave the voice channel" },
  { cmd: "voice",                                                        emoji: "🔊",  desc: "Voice chat opt-in and controls" },
  { cmd: "subtitles",                                                    emoji: "📝",  desc: "Show or hide opted-in voice transcripts" },
  { cmd: "karaoke",       aliases: ["k"],                                emoji: "🎤",  desc: "Karaoke mode" },
  { cmd: "shazam",                                                       emoji: "🎵",  desc: "Identify the current song" },
  { cmd: "playlist",                                                     emoji: "📁",  desc: "Manage playlists" },
  { cmd: "ask",         aliases: ["ia"],                                 emoji: "🤖",  desc: "Ask the AI a question" },
  { cmd: "ai",                                                           emoji: "🥊",  desc: "AI battle between two bots" },
  { cmd: "image",                                                        emoji: "🖼️",  desc: "Generate an AI image" },
  { cmd: "help",          aliases: ["aide"],                             emoji: "❓",  desc: "Help & command list" },
  { cmd: "guide",         aliases: ["instruction", "guia"],              emoji: "📖",  desc: "Moderator setup guide" },
  { cmd: "birthday",      aliases: ["anniversaire", "b"],               emoji: "🎂",  desc: "Manage birthdays" },
  { cmd: "agenda",        aliases: ["calendar"],                        emoji: "📅",  desc: "Private agenda and reminders" },
  { cmd: "timer",                                                       emoji: "⏱️", desc: "Start or cancel a private timer" },
  { cmd: "poll",          aliases: ["sondage"],                          emoji: "📊",  desc: "Create a poll" },
  { cmd: "quest",                                                        emoji: "⚔️",  desc: "Quest system" },
  { cmd: "prefix",                                                       emoji: "⚙️",  desc: "Change the bot prefix" },
  { cmd: "suggest",   aliases: ["suggestion", "sugerencia"],             emoji: "💡",  desc: "Turn command suggestions on or off" },
  { cmd: "unblock",                                                      emoji: "🔓",  desc: "Unblock a user (admin only)" },
  { cmd: "surprise",      aliases: ["hasard", "random"],             emoji: "🎁",  desc: "Discover a random command" },
  { cmd: "admin",                                                        emoji: "⚙️",  desc: "Configure admin channel (admin only)" },
];

const SURPRISE_EXCLUDED = new Set(["admin", "unblock", "help", "surprise", "prefix"]);

/** Pick a discoverable command for !surprise (never admin-only or meta commands). */
export function randomDiscoverableCommand(random: () => number = Math.random): CommandEntry {
  const pool = COMMANDS.filter((entry) => !SURPRISE_EXCLUDED.has(entry.cmd));
  const index = Math.min(pool.length - 1, Math.max(0, Math.floor(random() * pool.length)));
  return pool[index]!;
}
