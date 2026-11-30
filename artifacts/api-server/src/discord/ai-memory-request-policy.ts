export type ExplicitMemoryScope = "member" | "server";

export interface ExplicitMemoryRequest {
  scope: ExplicitMemoryScope;
  text: string;
}

const MEMBER_PREFIX = /^(?:m[eé]morise|m[eé]moriser|retiens|retient|souviens-toi|n['’]oublie pas|garde en m[eé]moire|remember)(?:\s+que|\s+that)?\s+(.+)$/iu;
const SERVER_PREFIX = /^(?:m[eé]morise|m[eé]moriser|retiens|retient|souviens-toi|remember)\s+(?:pour|dans|au|for)\s+(?:(?:le|the)\s+)?(?:serveur|server)(?:\s+que|\s+that)?\s+(.+)$/iu;

export function parseExplicitMemoryRequest(text: string): ExplicitMemoryRequest | null {
  const normalized = text.trim().replace(/\s+/g, " ");
  if (!normalized) return null;

  const serverMatch = normalized.match(SERVER_PREFIX);
  if (serverMatch?.[1]?.trim()) return { scope: "server", text: serverMatch[1].trim() };

  const memberMatch = normalized.match(MEMBER_PREFIX);
  if (memberMatch?.[1]?.trim()) return { scope: "member", text: memberMatch[1].trim() };

  return null;
}
