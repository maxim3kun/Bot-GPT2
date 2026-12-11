import OpenAI from "openai";

export const MAX_GROQ_TEXT_KEYS = 20;
const FALLBACK_COOLDOWN_MS = 5 * 60_000;
const MAX_COOLDOWN_MS = 24 * 60 * 60_000;
const MAX_TRANSIENT_ATTEMPTS_PER_REQUEST = 2;

export type GroqCredential = { id: string; apiKey: string };
export type GroqCooldownSource =
  | "retry_after"
  | "reset_requests"
  | "reset_tokens"
  | "provider_message"
  | "fallback";
export type GroqRateLimitEvent = {
  keyId: string;
  status: 429;
  cooldownMs: number;
  cooldownSource: GroqCooldownSource;
  model?: string;
  providerCode?: string;
};
export type GroqPoolCallbacks = {
  onRateLimit?: (event: GroqRateLimitEvent) => void;
};

type ProviderSlot = GroqCredential & {
  client: OpenAI;
  cooldownUntil: number;
  disabled: boolean;
  inFlight: number;
};

type ProviderFailure = {
  status?: unknown;
  code?: unknown;
  name?: unknown;
  message?: unknown;
  error?: { code?: unknown; message?: unknown } | null;
  headers?: { get?: (name: string) => string | null } | Record<string, string | undefined>;
};

export type GroqPoolOptions = {
  now?: () => number;
  clientFactory?: (apiKey: string) => OpenAI;
  /** Max simultaneous calls across the pool. Defaults to one per key, so a
   * single key is serialized instead of bursting into Groq's TPM limit. */
  maxConcurrent?: number;
  /** How long a request may wait out a 429 cooldown and retry once when no
   * other key can take over. 0 disables waiting. Default 25 s. */
  maxRateLimitWaitMs?: number;
  /** Max requests waiting for a concurrency slot. Default 20. */
  maxQueued?: number;
  sleep?: (ms: number) => Promise<void>;
} & GroqPoolCallbacks;

function boundedInt(value: string | undefined, fallback: number, min: number, max: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.min(max, Math.max(min, Math.trunc(parsed))) : fallback;
}

export class GroqPoolUnavailableError extends Error {
  readonly status: number;
  readonly retryAfterMs: number;

  constructor(retryAfterMs: number, status = 429) {
    super("All configured Groq text keys are temporarily unavailable");
    this.name = "GroqPoolUnavailableError";
    this.retryAfterMs = retryAfterMs;
    this.status = status;
  }
}

export function readGroqCredentials(environment: NodeJS.ProcessEnv = process.env): GroqCredential[] {
  const credentials: GroqCredential[] = [];
  const seen = new Set<string>();
  if (!environment["GROQ_API_KEY"]?.trim()) return credentials;
  const add = (id: string) => {
    const apiKey = environment[id]?.trim();
    if (!apiKey || seen.has(apiKey) || credentials.length >= MAX_GROQ_TEXT_KEYS) return;
    seen.add(apiKey);
    credentials.push({ id, apiKey });
  };

  add("GROQ_API_KEY");
  for (let index = 2; index <= MAX_GROQ_TEXT_KEYS; index++) add(`GROQ_API_KEY_${index}`);
  return credentials;
}

function errorHeader(error: ProviderFailure, name: string): string | undefined {
  const headers = error.headers;
  if (!headers) return undefined;
  if (typeof headers.get === "function") return headers.get(name) ?? undefined;
  const value = Object.entries(headers).find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1];
  return typeof value === "string" ? value : undefined;
}

function parseDurationMs(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const numeric = Number(trimmed);
  if (Number.isFinite(numeric) && numeric >= 0) return numeric * 1_000;
  // Groq writes compound durations such as "1m17.5s" in reset headers and
  // in its error message; sum every unit instead of reading only the first.
  if (!/^(?:\d+(?:\.\d+)?\s*(?:ms|s|m|h))+$/.test(trimmed)) return null;
  let total = 0;
  for (const match of trimmed.matchAll(/(\d+(?:\.\d+)?)\s*(ms|s|m|h)/gi)) {
    const factor = match[2]!.toLowerCase() === "ms" ? 1
      : match[2]!.toLowerCase() === "s" ? 1_000
        : match[2]!.toLowerCase() === "m" ? 60_000 : 3_600_000;
    total += Number(match[1]) * factor;
  }
  return total;
}

export function groqCooldownDetails(
  error: unknown,
  now = Date.now(),
): Pick<GroqRateLimitEvent, "cooldownMs" | "cooldownSource"> {
  if (!error || typeof error !== "object") {
    return { cooldownMs: FALLBACK_COOLDOWN_MS, cooldownSource: "fallback" };
  }
  const failure = error as ProviderFailure;
  const retryAfter = errorHeader(failure, "retry-after");
  if (retryAfter) {
    const duration = parseDurationMs(retryAfter);
    if (duration !== null) {
      return {
        cooldownMs: Math.min(MAX_COOLDOWN_MS, Math.max(1_000, duration)),
        cooldownSource: "retry_after",
      };
    }
    const retryDate = Date.parse(retryAfter);
    if (Number.isFinite(retryDate)) {
      return {
        cooldownMs: Math.min(MAX_COOLDOWN_MS, Math.max(1_000, retryDate - now)),
        cooldownSource: "retry_after",
      };
    }
  }

  for (const [header, cooldownSource] of [
    ["x-ratelimit-reset-requests", "reset_requests"],
    ["x-ratelimit-reset-tokens", "reset_tokens"],
  ] as const) {
    const value = errorHeader(failure, header);
    if (!value) continue;
    const duration = parseDurationMs(value);
    if (duration !== null) {
      return {
        cooldownMs: Math.min(MAX_COOLDOWN_MS, Math.max(1_000, duration)),
        cooldownSource,
      };
    }
  }

  const message = typeof failure.message === "string" ? failure.message
    : typeof failure.error?.message === "string" ? failure.error.message : "";
  const retryHint = message.match(/try again in\s+((?:\d+(?:\.\d+)?\s*(?:ms|s|m|h))+)/i);
  if (retryHint) {
    const duration = parseDurationMs(retryHint[1]!);
    if (duration !== null) {
      return {
        cooldownMs: Math.min(MAX_COOLDOWN_MS, Math.max(1_000, duration)),
        cooldownSource: "provider_message",
      };
    }
  }
  return { cooldownMs: FALLBACK_COOLDOWN_MS, cooldownSource: "fallback" };
}

export function groqCooldownMs(error: unknown, now = Date.now()): number {
  return groqCooldownDetails(error, now).cooldownMs;
}

function providerStatus(error: unknown): number | null {
  if (!error || typeof error !== "object") return null;
  const status = (error as ProviderFailure).status;
  return typeof status === "number" ? status : null;
}

function isConnectionFailure(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const failure = error as ProviderFailure;
  const transientCodes = new Set([
    "ECONNRESET", "ETIMEDOUT", "EAI_AGAIN", "ECONNREFUSED", "ENOTFOUND",
    "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET",
  ]);
  return (typeof failure.code === "string" && transientCodes.has(failure.code)) ||
    failure.name === "APIConnectionError" ||
    failure.name === "APIConnectionTimeoutError";
}

function canFailOver(error: unknown): boolean {
  const status = providerStatus(error);
  return status === 429 || status === 401 || status === 403 ||
    status === 408 || (status !== null && status >= 500 && status <= 599) ||
    isConnectionFailure(error);
}

export function createGroqApiClient(apiKey: string): OpenAI {
  return new OpenAI({
    apiKey,
    baseURL: "https://api.groq.com/openai/v1",
    timeout: 45_000,
    maxRetries: 0,
  });
}

export class GroqTextProviderPool {
  private readonly slots: ProviderSlot[];
  private readonly now: () => number;
  private activeIndex = 0;
  private readonly clientFacade: OpenAI;
  private readonly callbacks: GroqPoolCallbacks;
  private readonly maxConcurrent: number;
  private readonly maxRateLimitWaitMs: number;
  private readonly maxQueued: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private running = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(
    credentials: readonly GroqCredential[],
    options: GroqPoolOptions = {},
  ) {
    this.now = options.now ?? Date.now;
    this.callbacks = options;
    this.maxConcurrent = Math.max(1, Math.trunc(options.maxConcurrent ?? credentials.length));
    this.maxRateLimitWaitMs = Math.max(0, options.maxRateLimitWaitMs ?? 25_000);
    this.maxQueued = Math.max(0, Math.trunc(options.maxQueued ?? 20));
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    const clientFactory = options.clientFactory ?? createGroqApiClient;
    this.slots = credentials.slice(0, MAX_GROQ_TEXT_KEYS).map((credential) => ({
      ...credential,
      client: clientFactory(credential.apiKey),
      cooldownUntil: 0,
      disabled: false,
      inFlight: 0,
    }));
    if (!this.slots.length) throw new Error("At least one Groq credential is required");
    this.clientFacade = this.createClientFacade(this.slots[0]!.client);
  }

  get client(): OpenAI {
    return this.clientFacade;
  }

  get configuredKeyCount(): number {
    return this.slots.length;
  }

  async execute<T>(
    operation: (client: OpenAI) => Promise<T>,
    requestMetadata: { model?: string } = {},
  ): Promise<T> {
    await this.acquireSlot();
    try {
      return await this.executeWithRateLimitWait(operation, requestMetadata);
    } finally {
      this.releaseSlot();
    }
  }

  private acquireSlot(): Promise<void> {
    if (this.running < this.maxConcurrent) {
      this.running++;
      return Promise.resolve();
    }
    if (this.waiters.length >= this.maxQueued) {
      return Promise.reject(new GroqPoolUnavailableError(10_000));
    }
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  private releaseSlot(): void {
    const next = this.waiters.shift();
    if (next) next();
    else this.running--;
  }

  /**
   * With no spare key to fail over to, a short Groq cooldown (the usual
   * ~17 s tokens-per-minute window) is waited out and the request retried
   * once, instead of failing the user's message. The provider's own
   * retry-after is always respected; nothing is sent during the pause.
   */
  private async executeWithRateLimitWait<T>(
    operation: (client: OpenAI) => Promise<T>,
    requestMetadata: { model?: string },
  ): Promise<T> {
    try {
      return await this.executeOnce(operation, requestMetadata);
    } catch (error) {
      if (!(error instanceof GroqPoolUnavailableError) || error.status !== 429 ||
          this.maxRateLimitWaitMs <= 0 || error.retryAfterMs > this.maxRateLimitWaitMs) {
        throw error;
      }
      await this.sleep(error.retryAfterMs + 250);
      return this.executeOnce(operation, requestMetadata);
    }
  }

  private async executeOnce<T>(
    operation: (client: OpenAI) => Promise<T>,
    requestMetadata: { model?: string } = {},
  ): Promise<T> {
    const currentTime = this.now();
    const preferredStartIndex = this.activeIndex;
    this.activeIndex = (this.activeIndex + 1) % this.slots.length;
    const firstSlot = this.selectAvailableSlot(currentTime, new Set(), preferredStartIndex);
    if (!firstSlot) throw this.unavailableError(currentTime);

    let lastError: unknown;
    const attempted = new Set<ProviderSlot>();
    let attemptLimit = Math.min(MAX_TRANSIENT_ATTEMPTS_PER_REQUEST, this.slots.length);
    for (let attempt = 0; attempt < attemptLimit; attempt++) {
      const slot = attempt === 0
        ? firstSlot
        : this.selectAvailableSlot(this.now(), attempted, (this.slots.indexOf(firstSlot) + 1) % this.slots.length);
      if (!slot) break;
      attempted.add(slot);
      slot.inFlight++;
      try {
        return await operation(slot.client);
      } catch (error) {
        lastError = error;
        const status = providerStatus(error);
        if (status === 429) {
          const cooldown = groqCooldownDetails(error, this.now());
          const cooldownMs = cooldown.cooldownMs;
          slot.cooldownUntil = this.now() + cooldownMs;
          attemptLimit = this.slots.length;
          const failure = error && typeof error === "object" ? error as ProviderFailure : {};
          const rawCode = typeof failure.code === "string" ? failure.code
            : typeof failure.error?.code === "string" ? failure.error.code : undefined;
          const providerCode = rawCode && /^[a-z0-9_.-]{1,48}$/i.test(rawCode)
            ? rawCode
            : undefined;
          const model = typeof requestMetadata.model === "string" &&
            /^[a-z0-9][a-z0-9._:/-]{0,79}$/i.test(requestMetadata.model)
            ? requestMetadata.model
            : undefined;
          try {
            this.callbacks.onRateLimit?.({
              keyId: slot.id,
              status: 429,
              cooldownMs,
              cooldownSource: cooldown.cooldownSource,
              ...(model ? { model } : {}),
              ...(providerCode ? { providerCode } : {}),
            });
          } catch { /* Telemetry cannot block failover. */ }
        }
        if (status === 401 || status === 403) {
          slot.disabled = true;
          attemptLimit = this.slots.length;
        }
        if (!canFailOver(error)) throw error;
        if (attempt > 0 && status !== 429 && status !== 401 && status !== 403) break;
      } finally {
        slot.inFlight--;
      }
    }
    if (!this.selectAvailableSlot(this.now(), new Set(), this.activeIndex)) {
      throw this.unavailableError(this.now());
    }
    throw lastError ?? new GroqPoolUnavailableError(FALLBACK_COOLDOWN_MS);
  }

  private unavailableError(currentTime: number): GroqPoolUnavailableError {
    const notDisabled = this.slots.filter((slot) => !slot.disabled);
    if (!notDisabled.length) return new GroqPoolUnavailableError(FALLBACK_COOLDOWN_MS, 503);
    const nextReadyAt = Math.min(...notDisabled.map((slot) => slot.cooldownUntil));
    return new GroqPoolUnavailableError(Math.max(1_000, nextReadyAt - currentTime));
  }

  private selectAvailableSlot(
    currentTime: number,
    excluded: ReadonlySet<ProviderSlot>,
    preferredStartIndex: number,
  ): ProviderSlot | null {
    const candidates = this.slots.map((slot, index) => ({
      slot,
      distance: (index - preferredStartIndex + this.slots.length) % this.slots.length,
    })).filter(({ slot }) =>
      !excluded.has(slot) && !slot.disabled && slot.cooldownUntil <= currentTime
    ).sort((left, right) =>
      left.slot.inFlight - right.slot.inFlight || left.distance - right.distance
    );
    return candidates[0]?.slot ?? null;
  }

  private createClientFacade(primary: OpenAI): OpenAI {
    const pool = this;
    const chatFacade = new Proxy(primary.chat, {
      get(chatTarget, property) {
        if (property !== "completions") return Reflect.get(chatTarget, property, chatTarget);
        return new Proxy(chatTarget.completions, {
          get(completionTarget, completionProperty) {
            if (completionProperty === "create") {
              return (body: OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming, requestOptions?: OpenAI.RequestOptions) =>
                pool.execute(
                  (client) => client.chat.completions.create(body, requestOptions),
                  { model: body.model },
                );
            }
            const value = Reflect.get(completionTarget, completionProperty, completionTarget);
            return typeof value === "function" ? value.bind(completionTarget) : value;
          },
        });
      },
    });
    return new Proxy(primary, {
      get(target, property, receiver) {
        if (property === "chat") return chatFacade;
        const value = Reflect.get(target, property, receiver) as unknown;
        return typeof value === "function" ? value.bind(target) : value;
      },
    }) as OpenAI;
  }
}

export function createGroqTextProviderPool(
  environment: NodeJS.ProcessEnv = process.env,
  options: GroqPoolOptions = {},
): GroqTextProviderPool | null {
  const credentials = readGroqCredentials(environment);
  if (!credentials.length) return null;
  return new GroqTextProviderPool(credentials, {
    maxConcurrent: boundedInt(environment["GROQ_MAX_CONCURRENT_CALLS"], credentials.length, 1, 20),
    maxRateLimitWaitMs: boundedInt(environment["GROQ_RATE_LIMIT_WAIT_MS"], 25_000, 0, 60_000),
    maxQueued: boundedInt(environment["GROQ_QUEUE_MAX"], 20, 0, 100),
    ...options,
  });
}
