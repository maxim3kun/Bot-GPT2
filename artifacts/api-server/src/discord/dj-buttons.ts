import { ActionRowBuilder, ButtonBuilder, ButtonStyle } from "discord.js";
import { radioStates, getVolume } from "./radio.js";
import { BUILT_IN_PADS } from "./soundboard.js";
import { FX_PRESETS, type FxPreset, getDjMode, guildActiveFxId, isDjLoopEnabled } from "./dj-state.js";

// ── Button rows ───────────────────────────────────────────────────────────────

export function buildDjButtonRows(guildId: string): ActionRowBuilder<ButtonBuilder>[] {
  const state     = radioStates.get(guildId);
  const paused    = state?.paused ?? false;
  const loopOn    = isDjLoopEnabled(guildId);
  const isRadio   = !!(state?.stationKey);
  const vol       = getVolume(guildId);
  const canRewind = !!(state?.youtubeTitle && !isRadio);
  const mode      = getDjMode(guildId);

  const radioActive = (key: string) => state?.stationKey === key;

  // ── Row 1 — Transport (always visible) ────────────────────────────────────
  const row1 = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId("dj:rewind")
      .setEmoji("⏮️")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(!canRewind),
    new ButtonBuilder()
      .setCustomId("dj:playpause")
      .setEmoji(paused ? "▶️" : "⏸️")
      .setStyle(paused ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("dj:skip")
      .setEmoji(isRadio ? "📻" : "⏭️")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId("dj:loop")
      .setEmoji("🔁")
      .setStyle(loopOn ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("dj:stop")
      .setEmoji("⏹️")
      .setStyle(ButtonStyle.Danger),
  );

  // ── Row 5 — Mode tabs (always visible): Deck · FX · Synth · ❤️ · 🎵 ──────
  const tabRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId("dj:tab:deck")
      .setLabel("🎚️ Deck")
      .setStyle(mode === "deck" ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("dj:tab:fx")
      .setLabel("🎛️ FX")
      .setStyle(mode === "fx" ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("dj:tab:synth")
      .setLabel("🎹 Synth")
      .setStyle(mode === "synth" ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("dj:like")
      .setEmoji("❤️")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("dj:nowplaying")
      .setEmoji("🎵")
      .setStyle(ButtonStyle.Primary),
  );

  // ── FX MODE — rows 2-4 are audio effect presets ──────────────────────────
  if (mode === "fx") {
    const activeId = guildActiveFxId.get(guildId) ?? "none";
    const makeFxRow = (presets: FxPreset[]) =>
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        ...presets.map(p =>
          new ButtonBuilder()
            .setCustomId(`dj:fx:${p.id}`)
            .setEmoji(p.emoji)
            .setLabel(p.label)
            .setStyle(activeId === p.id ? ButtonStyle.Success : p.style),
        ),
      );
    return [
      row1,
      makeFxRow(FX_PRESETS.slice(0, 5)),
      makeFxRow(FX_PRESETS.slice(5, 10)),
      makeFxRow(FX_PRESETS.slice(10)),
      tabRow,
    ];
  }

  // ── SYNTH MODE — rows 2-4 are soundboard effect pads ─────────────────────
  if (mode === "synth") {
    const pads = BUILT_IN_PADS.slice(0, 15); // 3 rows × 5 pads
    const makePadRow = (slice: typeof pads) =>
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        ...slice.map(p =>
          new ButtonBuilder()
            .setCustomId(`sb:pad:${p.id}`)
            .setEmoji(p.emoji)
            .setLabel(p.label)
            .setStyle(p.style),
        ),
      );
    return [row1, makePadRow(pads.slice(0, 5)), makePadRow(pads.slice(5, 10)), makePadRow(pads.slice(10, 15)), tabRow];
  }

  // ── DECK MODE — rows 2-4 are mixer + radio presets ────────────────────────
  const row2 = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId("dj:voldown")
      .setEmoji("🔉")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(vol <= 0.1),
    new ButtonBuilder()
      .setCustomId("dj:volup")
      .setEmoji("🔊")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(vol >= 2.0),
    new ButtonBuilder()
      .setCustomId("dj:shuffle")
      .setEmoji("🔀")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("dj:add")
      .setEmoji("➕")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId("dj:clear")
      .setEmoji("🗑️")
      .setStyle(ButtonStyle.Danger),
  );

  const row3 = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId("dj:radio:nrj")
      .setEmoji("🔥").setStyle(radioActive("nrj") ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("dj:radio:fun")
      .setEmoji("🎉").setStyle(radioActive("fun") ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("dj:radio:skyrock")
      .setEmoji("🎤").setStyle(radioActive("skyrock") ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("dj:radio:ouifm")
      .setEmoji("🎸").setStyle(radioActive("ouifm") ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("dj:radio:groove")
      .setEmoji("🌿").setStyle(radioActive("groove") ? ButtonStyle.Success : ButtonStyle.Secondary),
  );

  const row4 = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId("dj:radio:hiphop")
      .setEmoji("🎙️").setStyle(radioActive("hiphop") ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("dj:radio:hits90s")
      .setEmoji("💿").setStyle(radioActive("hits90s") ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("dj:radio:hits2000s")
      .setEmoji("📀").setStyle(radioActive("hits2000s") ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("dj:radio:jazz")
      .setEmoji("🎷").setStyle(radioActive("jazz") ? ButtonStyle.Success : ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("dj:radio:lush")
      .setEmoji("🌸").setStyle(radioActive("lush") ? ButtonStyle.Success : ButtonStyle.Secondary),
  );

  return [row1, row2, row3, row4, tabRow];
}
