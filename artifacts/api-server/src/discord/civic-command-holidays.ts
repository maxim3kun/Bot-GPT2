import { EmbedBuilder, type Message } from "discord.js";
import {
  CivicSourceError,
  getPublicHolidayCalendar,
  resolveHolidayCountry,
  type CivicLanguage,
  type PublicHoliday,
} from "./civic-data.js";
import { cleanExternalText, sendTyping, sourceFooter } from "./civic-command-format.js";
import { TEXT } from "./civic-command-text.js";

const REGION_NAMES: Record<string, Partial<Record<CivicLanguage, string>>> = {
  "England and Wales": {
    fr: "Angleterre et pays de Galles",
    es: "Inglaterra y Gales",
    de: "England und Wales",
    pt: "Inglaterra e País de Gales",
    it: "Inghilterra e Galles",
  },
  Scotland: { fr: "Écosse", es: "Escocia", de: "Schottland", pt: "Escócia", it: "Scozia" },
  "Northern Ireland": {
    fr: "Irlande du Nord",
    es: "Irlanda del Norte",
    de: "Nordirland",
    pt: "Irlanda do Norte",
    it: "Irlanda del Nord",
  },
};

function localizedRegion(region: string, language: CivicLanguage): string {
  return REGION_NAMES[region]?.[language] ?? region;
}

function groupHolidayRows(holidays: PublicHoliday[]): Array<{ title: string; lines: string[] }> {
  const groups = new Map<string, PublicHoliday[]>();
  for (const holiday of holidays) {
    const label = holiday.region ?? (holiday.global ? "national" : "regional");
    groups.set(label, [...(groups.get(label) ?? []), holiday]);
  }
  const result: Array<{ title: string; lines: string[] }> = [];
  for (const [title, rows] of groups) {
    for (let offset = 0; offset < rows.length; offset += 8) {
      result.push({
        title,
        lines: rows.slice(offset, offset + 8).map((holiday) => {
          const name = holiday.localName && holiday.localName !== holiday.name
            ? `${holiday.localName} (${holiday.name})`
            : holiday.localName || holiday.name;
          const location = holiday.counties?.length ? ` — ${holiday.counties.join(", ")}` : "";
          return `• **${holiday.date}** · ${cleanExternalText(name, 100)}${cleanExternalText(location, 100)}`;
        }),
      });
    }
  }
  return result;
}

export async function handleHolidays(message: Message, args: string[], language: CivicLanguage): Promise<void> {
  const copy = TEXT[language];
  if (!args.length) {
    await message.reply(copy.holidayUsage);
    return;
  }
  const yearTokenIndex = args.findIndex((arg) => /^\d{4}$/.test(arg));
  const year = yearTokenIndex >= 0 ? Number(args[yearTokenIndex]) : new Date().getUTCFullYear();
  const countryName = args.filter((_, index) => index !== yearTokenIndex).join(" ").trim();
  if (!countryName) {
    await message.reply(copy.holidayUsage);
    return;
  }
  await sendTyping(message);
  try {
    const matches = await resolveHolidayCountry(countryName, language);
    if (!matches.length) {
      await message.reply(copy.countryMissing);
      return;
    }
    if (matches.length > 1) {
      const codes = matches.slice(0, 10).map((country) => `\`${country.countryCode}\` ${cleanExternalText(country.name, 80)}`).join(" · ");
      await message.reply(`${copy.countryAmbiguous}: ${codes}`);
      return;
    }
    const country = matches[0]!;
    const calendar = await getPublicHolidayCalendar(country.countryCode, year);
    const wantsEnglandOnly = ["angleterre", "england"].includes(
      countryName.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().trim(),
    );
    const rows = wantsEnglandOnly
      ? calendar.holidays.filter((holiday) => holiday.region === "England and Wales")
      : calendar.holidays;
    if (!rows.length) {
      await message.reply(copy.holidayUnavailable);
      return;
    }
    const embed = new EmbedBuilder()
      .setColor(0x248f64)
      .setTitle(`${cleanExternalText(country.name, 100)} · ${year}`)
      .setDescription(calendar.source === "GOV.UK"
        ? copy.holidayOfficial
        : copy.holidayDisclaimer)
      .setFooter({ text: sourceFooter(calendar.source, calendar.fetchedAt, language) });
    for (const group of groupHolidayRows(rows).slice(0, 20)) {
      const title = group.title === "national"
        ? copy.national
        : group.title === "regional"
          ? copy.regional
          : `${copy.region}: ${localizedRegion(group.title, language)}`;
      embed.addFields({ name: title, value: group.lines.join("\n").slice(0, 1_024) || "—" });
    }
    await message.reply({ embeds: [embed] });
  } catch (error) {
    await message.reply(error instanceof CivicSourceError && error.reason === "unsupported"
      ? copy.holidayUnavailable
      : copy.sourceUnavailable);
  }
}
