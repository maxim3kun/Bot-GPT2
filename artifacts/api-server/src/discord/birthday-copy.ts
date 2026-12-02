import type { UserLang } from "./user-lang-store.js";

export interface BirthdayCopy {
  addUsage: string;
  invalidDate: string;
  serverOnly: string;
  saved: (displayName: string, date: string) => string;
  empty: string;
  todayBadge: string;
  inDays: (days: number) => string;
  listTitle: string;
  registered: (count: number) => string;
  channelSet: (channelId: string) => string;
  notFound: string;
  removeOwnOnly: string;
  memberLookupFailed: string;
  removed: (displayName: string) => string;
  helpTitle: string;
  helpDescription: string;
  announcementTitle: (emoji: string) => string;
  announcementDescription: (userId: string, displayName: string) => string;
}

const EN_MONTHS = [
  "", "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

const FR_MONTHS = [
  "", "janvier", "février", "mars", "avril", "mai", "juin",
  "juillet", "août", "septembre", "octobre", "novembre", "décembre",
];

const ENGLISH: BirthdayCopy = {
  addUsage: "❌ Usage: `!birthday add DD/MM [@user]`",
  invalidDate: "❌ Invalid date. Use the format `DD/MM`, e.g. `!birthday add 25/12`",
  serverOnly: "❌ Use this command in a server. Birthday records follow the user across servers, while lists and announcements stay server-specific.",
  saved: (name, date) => `🎂 Birthday saved! **${name}** — **${date}** 🎉`,
  empty: "📋 No birthdays registered for this server’s members yet!",
  todayBadge: " 🎉 **TODAY!**",
  inDays: (days) => ` *(in ${days} day${days === 1 ? "" : "s"})*`,
  listTitle: "🎂 Birthdays of Server Members",
  registered: (count) => `${count} birthday${count === 1 ? "" : "s"} registered`,
  channelSet: (channelId) => `📢 Birthdays will be announced in <#${channelId}>!`,
  notFound: "❌ No birthday found for this user.",
  removeOwnOnly: "❌ You can only delete your own birthday.",
  memberLookupFailed: "❌ I couldn’t verify this server’s members, so I can’t safely show the birthday list right now.",
  removed: (name) => `🗑️ Birthday for **${name}** removed.`,
  helpTitle: "🎂 Birthday Command",
  helpDescription:
    "`!birthday add DD/MM [@user]` — Register a birthday\n" +
    "`!birthday list` — View all birthdays\n" +
    "`!birthday channel [#channel]` — Set the announcement channel\n" +
    "`!birthday remove` / `supprimer` — Remove your own birthday\n" +
    "\nAlias: `!b` works for all subcommands",
  announcementTitle: (emoji) => `${emoji} Happy Birthday!`,
  announcementDescription: (userId, name) =>
    `The whole team wishes a very happy birthday to <@${userId}>! 🎉\n\n` +
    `**${name}**, we hope your day is filled with joy! 🎂`,
};

const FRENCH: BirthdayCopy = {
  addUsage: "❌ Utilisation : `!birthday add DD/MM [@membre]`",
  invalidDate: "❌ Date invalide. Utilise le format `DD/MM`, par exemple `!birthday add 25/12`.",
  serverOnly: "❌ Utilise cette commande dans un serveur. L’anniversaire suit la personne entre les serveurs, mais chaque liste et annonce reste propre à son serveur.",
  saved: (name, date) => `🎂 Anniversaire enregistré ! **${name}** — **${date}** 🎉`,
  empty: "📋 Aucun anniversaire enregistré pour les membres de ce serveur !",
  todayBadge: " 🎉 **AUJOURD’HUI !**",
  inDays: (days) => ` *(dans ${days} jour${days === 1 ? "" : "s"})*`,
  listTitle: "🎂 Anniversaires des membres du serveur",
  registered: (count) => `${count} anniversaire${count === 1 ? "" : "s"} enregistré${count === 1 ? "" : "s"}`,
  channelSet: (channelId) => `📢 Les anniversaires seront annoncés dans <#${channelId}> !`,
  notFound: "❌ Aucun anniversaire trouvé pour cette personne.",
  removeOwnOnly: "❌ Tu peux uniquement supprimer ton propre anniversaire.",
  memberLookupFailed: "❌ Je n’ai pas pu vérifier les membres du serveur. Je ne peux donc pas afficher la liste en toute sécurité pour le moment.",
  removed: (name) => `🗑️ L’anniversaire de **${name}** a été supprimé.`,
  helpTitle: "🎂 Commande des anniversaires",
  helpDescription:
    "`!birthday add DD/MM [@membre]` — Enregistrer un anniversaire\n" +
    "`!birthday list` — Voir les anniversaires enregistrés\n" +
    "`!birthday channel [#salon]` — Choisir le salon des annonces\n" +
    "`!birthday remove` / `supprimer` — Supprimer ton propre anniversaire\n" +
    "\nAlias : `!b` fonctionne avec toutes les sous-commandes",
  announcementTitle: (emoji) => `${emoji} Joyeux anniversaire !`,
  announcementDescription: (userId, name) =>
    `Toute l’équipe souhaite un très joyeux anniversaire à <@${userId}> ! 🎉\n\n` +
    `**${name}**, nous espérons que ta journée sera remplie de joie ! 🎂`,
};

export function getBirthdayCopy(language: UserLang): BirthdayCopy {
  return language === "fr" ? FRENCH : ENGLISH;
}

export function formatBirthdayDate(day: number, month: number, language: UserLang): string {
  const monthName = (language === "fr" ? FR_MONTHS : EN_MONTHS)[month] ?? String(month);
  return language === "fr" ? `${day} ${monthName}` : `${monthName} ${day}`;
}
