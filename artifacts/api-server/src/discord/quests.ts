// Façade quêtes : ré-exporte l’API publique des modules quest-* (voir README).
export {
  type Quest, type UserProfile, type NaturalQuestRequest, parseNaturalQuestRequest,
  normalizeGeneratedQuest, countCompletedQuests,
} from "./quest-core.js";
export { initQuestStore } from "./quest-store.js";
export { buildQuestEmbed } from "./quest-embeds.js";
export { handleQuestProposalButton } from "./quest-proposals.js";
export {
  MAX_WEEKLY_QUEST_REMINDERS, getQuestReminderWeekKey, createQuestReminderSchedule,
  handleQuestReminderButton, runQuestReminderCycle, startQuestReminders,
} from "./quest-reminders.js";
export {
  setReminderChannel, markAllQuestsDone, showQuestStats, setSchedule, buildQuestCommandHelp,
  showQuestList, markQuestDone, showQuestProfile, getUserQuestData, setBullyMode, resetQuests,
} from "./quest-commands.js";
export {
  startQuestSetup, addQuestWithCoach, handleNaturalQuestRequest, improveActiveQuests, negotiateQuests,
} from "./quest-coach.js";
