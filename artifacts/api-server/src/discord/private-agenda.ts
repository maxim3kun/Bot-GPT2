// Façade agenda privé : ré-exporte l’API publique des modules private-agenda-* (voir README).
export { type PrivateAgendaDependencies } from "./private-agenda-core.js";
export {
  type AgendaDeletionAction,
  handlePrivateAgendaDeletionButton,
  requestPrivateAgendaDeletionConfirmation,
} from "./private-agenda-deletion.js";
export { buildReminderSnoozeRow } from "./private-agenda-ui.js";
export {
  cancelPrivateAgendaReminder,
  deletePrivateAgendaEvent,
  editPrivateAgendaEvent,
  getPrivateAgendaTimezone,
  listConversationAgendaEvents,
  type RecentAgendaUndoResult,
  reschedulePrivateAgendaReminder,
  snoozePrivateAgendaReminder,
  undoRecentPrivateAgendaEvent,
} from "./private-agenda-events.js";
export {
  type ConversationReminderResult,
  createConversationAgendaEvent,
  createConversationReminder,
  listPendingConversationReminders,
  type PendingConversationReminderList,
} from "./private-agenda-conversation.js";
export { handlePrivateAgendaCommand, handlePrivateTimerCommand } from "./private-agenda-commands.js";
export { runPrivateAgendaReminderCycle, startPrivateAgendaReminderScheduler } from "./private-agenda-scheduler.js";
