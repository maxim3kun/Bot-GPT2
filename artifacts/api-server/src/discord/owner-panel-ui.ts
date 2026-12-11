import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  type MessageComponentInteraction,
} from "discord.js";

export type PanelOption = { label: string; value: string; description?: string };
export type ScheduleRepeat = "set" | "daily";
export type OwnerPanelModalKind = "memory:add" | "commands:create" | "commands:create-action" | "commands:edit-text" | "commands:edit-action" | "welcome:message" | "schedule:once" | "schedule:daily" | "schedule:cancel" | "server:prefix";
export type OwnerPanelRow = ReturnType<typeof selectRow> | ReturnType<typeof buttonRow>;
export type OwnerPanelUpdate = (content: string, row?: OwnerPanelRow) => Promise<void>;
export type OwnerPanelShowModal = (
  interaction: MessageComponentInteraction,
  kind: OwnerPanelModalKind,
  guildId?: string,
  channelId?: string,
  commandName?: string,
) => Promise<void>;
export type OwnerPanelShowConfirm = (
  interaction: MessageComponentInteraction,
  action: Parameters<typeof showOwnerPanelConfirm>[3],
  prompt: string,
) => Promise<void>;

export interface OwnerPanelState {
  selectedGuildId: string | null;
  pendingSchedule: ScheduleRepeat | null;
  pendingConfirmation: "memory:forget-all" | "welcome:clear" | null;
}


export function selectRow(customId: string, placeholder: string, options: PanelOption[]) {
  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(customId)
      .setPlaceholder(placeholder.slice(0, 150))
      .setMinValues(1)
      .setMaxValues(1)
      .addOptions(options.slice(0, 25).map((option) => ({
        label: option.label.slice(0, 100),
        value: option.value.slice(0, 100),
        ...(option.description ? { description: option.description.slice(0, 100) } : {}),
      }))),
  );
}

export function multiSelectRow(customId: string, placeholder: string, options: PanelOption[], maxValues: number) {
  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(customId)
      .setPlaceholder(placeholder.slice(0, 150))
      .setMinValues(1)
      .setMaxValues(maxValues)
      .addOptions(options.slice(0, 25).map((option) => ({
        label: option.label.slice(0, 100),
        value: option.value.slice(0, 100),
        ...(option.description ? { description: option.description.slice(0, 100) } : {}),
      }))),
  );
}

export function buttonRow(buttons: Array<{ id: string; label: string; style: ButtonStyle }>) {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    buttons.map(({ id, label, style }) =>
      new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style),
    ),
  );
}

export function menuPayload(content: string, row?: ReturnType<typeof selectRow> | ReturnType<typeof buttonRow>) {
  return {
    content,
    components: row ? [row] : [],
    allowedMentions: { parse: [] },
  };
}

export async function showOwnerPanelConfirm(
  state: OwnerPanelState,
  panelId: string,
  interaction: MessageComponentInteraction,
  action: "memory:forget-all" | "welcome:clear",
  prompt: string,
): Promise<void> {
  state.pendingConfirmation = action;
  await interaction.update(menuPayload(
    `⚠️ ${prompt}\nCette action supprimera le réglage ou les données indiqués.`,
    buttonRow([
      { id: `${panelId}:confirm`, label: "Confirmer", style: ButtonStyle.Danger },
      { id: `${panelId}:cancel`, label: "Annuler", style: ButtonStyle.Secondary },
    ]),
  ));
}
