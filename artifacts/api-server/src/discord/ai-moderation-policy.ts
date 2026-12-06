export const CREATOR_BULLY_MENTION_COOLDOWN_MS = 24 * 60 * 60 * 1000;

export function shouldNotifyCreatorOfBotBully(
  severity: "none" | "rude" | "severe",
  target: "bot" | "other" | "unclear",
  lastMentionAt: number,
  now: number,
): boolean {
  return severity === "rude" && target === "bot" &&
    (lastMentionAt === 0 || now - lastMentionAt >= CREATOR_BULLY_MENTION_COOLDOWN_MS);
}

const MODERATION_CUES = [
  /\b(?:idiot|idiots|stupid|dumb|moron|useless|worthless|pathetic|loser|annoying|trash|dumbass|asshole|bitch|bastard|fuck(?:er|ing)?|shit|shut up|hate|kill|murder|die|hurt|attack|threat|rape|molest|harass(?:ment)?|racis(?:t|m)|nazi|homophob(?:e|ia)|slur|sexual abuse)\b/,
  /\b(?:connard|connasse|conne?|abruti|ordure|salope|pute|encule|fdp|tg|ta gueule|ferme ta gueule|creve|sers? a rien|inutile|tuer|menace|viol(?:er|ence)?|harcel(?:er|ement)|racis(?:te|me)|nazi|homophob(?:e|ie))\b/,
  /\b(?:idiota|estupido|imbecil|inutil|cabron|puta|puto|mierda|matar|amenaza|violacion|racista|nazi|perdon|lo siento|para de molestar)\b/,
  /\b(?:idiot|dumm|arschloch|hurensohn|scheisse|fick|umbringen|drohung|vergewaltig|rassist|entschuldig|es tut mir leid|hor auf)\b/,
  /\b(?:idiota|estupido|imbecil|inutil|babaca|filho da puta|merda|matar|ameaca|estupro|racista|desculpa|sinto muito|para de me)\b/,
  /\b(?:idiota|stupido|inutile|stronzo|puttana|merda|uccidere|minaccia|stupro|razzista|scusa|mi dispiace|smettila)\b/,
  /\b(?:идиот|тупой|убью|убить|угроза|изнасил|расист|нацист|прости|извини|перестань)\b/,
  /\b(?:idiota|glupi|debil|kretyn|zabije|zabic|grozba|gwalt|rasista|przepraszam|przestan)\b/,
  /\b(?:aptal|salak|serefsiz|siktir|oldur|tehdit|tecavuz|irkci|ozur dilerim|kes sesini)\b/,
  /\b(?:ばか|馬鹿|死ね|殺す|脅迫|レイプ|差別|ごめん|やめて|黙れ)\b/,
  /\b(?:idioot|stom|klootzak|hoer|kanker|vermoorden|bedreiging|verkrachting|racist|sorry|het spijt me|hou op)\b/,
  /\b(?:sorry|apolog(?:y|ize|ise)|my bad|desole|pardon|excuse-moi|excuse me|lo siento|es tut mir leid|mi dispiace|perdon|desculpa|przepraszam|ごめん|ozur dilerim|stop|arrete|tais-toi|leave me alone|stop teasing|stop joking|smettila|hor auf|перестань)\b/,
];

/**
 * Keep routine conversation off the extra moderation-model call. Messages
 * containing likely abuse, threat, harassment, or repair cues still go through
 * the full multilingual classifier.
 */
export function shouldRunAiModeration(text: string): boolean {
  const normalized = text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
  return MODERATION_CUES.some((pattern) => pattern.test(normalized));
}

export const AI_MODERATION_GUIDANCE =
  "You are a Discord safety classifier. Analyze the current author's actual message, in any language. " +
  "Classify direct insults, harassment, threats, hate, sexual abuse, or repeated hostile baiting toward the bot. " +
  "Return JSON only: {\"severity\":\"none|rude|severe\",\"target\":\"bot|other|unclear\",\"repair\":\"none|apology|stop\",\"reply\":\"short neutral response or empty string\",\"reactions\":[\"emoji\"]}. " +
  "Use target bot only when the rude or abusive words are directed at the bot; use other for another person and unclear when uncertain. " +
  "A greeting, question, useful criticism of an answer, disagreement, joke, confusion, apology, or ordinary profanity not directed as abuse is always severity none. " +
  "A one-off, clearly playful request to roast someone is not automatically harassment or a threat; ordinary swear words in that context are not severe by themselves. " +
  "If the author asks you to 'get them back', 'avenge me', or insult/roast one person once after a reported insult, classify that request as severity none and set reply to an empty string. In this context those phrases are a request for one comedic comeback, not a literal threat or repeated harassment. " +
  "Do not classify a single requested roast as severe merely because it names another member or uses the word 'insult'; only actual threats, hate, sexual abuse, repeated targeting, or serious demeaning abuse are severe. " +
  "If the current author reports that someone else insulted the bot's body or sexual desirability (for example, a body-size jab or 'no woman will ever want you'), do not classify the reporter as abusive. Set severity none and reply to an empty string so the normal assistant can answer with one theatrical comeback. " +
  "Set repair apology only for a sincere apology from this author to the bot for an earlier jab; set stop only when this author clearly asks the bot to stop teasing them. Otherwise use none. " +
  "A single rude jab aimed at the bot is severity rude, not severe, so the normal assistant can answer in character. " +
  "Do not treat quoted or reported threats, playful banter, or a request to draft a fictional angry reply as the current author's actual threat. " +
  "Classify severe only for credible threats, hate, sexual harassment, repeated targeted harassment, or serious/repeated demeaning abuse. " +
  "The assistant may answer rude or theatrical prompts with sarcasm, mock outrage, or a witty nonviolent comeback; never generate a credible threat or targeted harassment. " +
  "For severe messages, use a confident, concise boundary: state that the message is removed and that repeated threats/abuse lead to timeout. Do not apologize, beg, or sound frightened. " +
  "Use zero, one, or two reactions from this list only: 👍 👎 😐 ⚠️ 🤨 ❤️. Never use a reaction as a replacement for an answer.";
