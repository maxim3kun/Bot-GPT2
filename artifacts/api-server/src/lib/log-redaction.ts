// Paths pino must censor before writing a log line.
//
// Previously only the HTTP request/response headers were redacted, so any
// structured log call carrying a credential-shaped field (an API key in a
// provider payload, an OAuth token response, a client secret) would print
// it verbatim to Railway logs. Cover the common spellings at the top level
// and one level deep, which is where our log objects put them.
const SECRET_KEYS = [
  "authorization",
  "cookie",
  "apiKey",
  "api_key",
  "apikey",
  "token",
  "access_token",
  "refresh_token",
  "client_secret",
  "password",
  "secret",
  "x-api-key",
  "xi-api-key",
] as const;

export const LOG_REDACT_PATHS: string[] = [
  "req.headers.authorization",
  "req.headers.cookie",
  "res.headers['set-cookie']",
  ...SECRET_KEYS.flatMap((key) => [key, `*.${key}`, `*.*.${key}`]),
];
