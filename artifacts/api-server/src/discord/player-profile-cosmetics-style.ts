import path from "node:path";
import { readFile } from "node:fs/promises";
import { AttachmentBuilder } from "discord.js";
import {
  getProfileCosmeticItem,
  type ProfileCosmeticItem,
  type ProfileCosmeticSlot,
} from "./profile-cosmetics-catalog.js";
import { logger } from "../lib/logger.js";
import type { PlayerProfileCardData } from "./player-profile.js";

export interface ProfileCosmeticSnapshot {
  ownedItemIds: string[];
  equipped: Partial<Record<ProfileCosmeticSlot, string>>;
  challengeRewardBoosts: number;
}

export interface ResolvedProfileStyle {
  banner: ProfileCosmeticItem | null;
  theme: ProfileCosmeticItem | null;
  title: ProfileCosmeticItem | null;
  badge: ProfileCosmeticItem | null;
}

export type ProfilePreviewDataLoader = () => Promise<PlayerProfileCardData>;

export class ProfileCosmeticAssetUnavailableError extends Error {
  constructor(readonly itemId: string, cause: unknown) {
    super("A profile cosmetic banner asset could not be loaded.", { cause });
    this.name = "ProfileCosmeticAssetUnavailableError";
  }
}

export function resolveProfileStyle(snapshot: ProfileCosmeticSnapshot): ResolvedProfileStyle {
  const owned = new Set(snapshot.ownedItemIds);
  const resolve = (slot: ProfileCosmeticSlot): ProfileCosmeticItem | null => {
    const id = snapshot.equipped[slot];
    const item = id ? getProfileCosmeticItem(id) : undefined;
    return item && item.kind === slot && owned.has(item.id) ? item : null;
  };
  return {
    banner: resolve("banner"),
    theme: resolve("theme"),
    title: resolve("title"),
    badge: resolve("badge"),
  };
}

export function resolveProfilePreviewStyle(
  snapshot: ProfileCosmeticSnapshot,
  selectedItemId: string,
): ResolvedProfileStyle {
  const selected = getProfileCosmeticItem(selectedItemId);
  if (!selected || selected.kind === "challenge-boost") return resolveProfileStyle(snapshot);
  return resolveProfileStyle({
    ...snapshot,
    ownedItemIds: [...new Set([...snapshot.ownedItemIds, selected.id])],
    equipped: { ...snapshot.equipped, [selected.kind]: selected.id },
  });
}

export async function loadProfileBannerAttachment(
  item: ProfileCosmeticItem | null,
  attachmentName = "profile-banner.gif",
): Promise<AttachmentBuilder | null> {
  if (!item?.bannerFile) return null;
  const runtimeDir = (globalThis as typeof globalThis & { __dirname?: string }).__dirname;
  const publicDir = runtimeDir ? path.resolve(runtimeDir, "../public") : path.resolve(process.cwd(), "public");
  const filePath = path.resolve(publicDir, "profile-cosmetics", item.bannerFile);
  try {
    const buffer = await readFile(filePath);
    if (buffer.toString("ascii", 0, 3) !== "GIF") throw new Error("Profile banner is not a GIF.");
    return new AttachmentBuilder(buffer, { name: attachmentName });
  } catch (err) {
    logger.error({ err, filePath, itemId: item.id }, "Could not load an equipped player profile banner");
    throw new ProfileCosmeticAssetUnavailableError(item.id, err);
  }
}
