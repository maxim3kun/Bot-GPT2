import type { NextFunction, Request, Response } from "express";
import { BoundedTtlCache } from "../lib/bounded-ttl-cache.js";

// Global per-IP rate limit for the HTTP API.
//
// Only two local limits existed before (Activity auth, dashboard login);
// everything else — including the unauthenticated, cost-incurring
// POST /api/suno/generate — could be hammered without bound. This adds a
// generous global ceiling plus a stricter tier for sensitive endpoints.
//
// Exempt: /healthz (Railway health checks) and /suno/callback (provider
// webhook; dropping it would lose generation results). The Discord
// Activity sits behind Discord's proxy, so many users can share one IP:
// the global default is deliberately high and only stops runaway loops.

export const DEFAULT_API_RATE_LIMIT_PER_MINUTE = 600;
export const DEFAULT_API_RATE_LIMIT_SENSITIVE_PER_MINUTE = 20;

const EXEMPT_PATHS = new Set(["/healthz", "/suno/callback"]);
const SENSITIVE_PATHS = new Set(["/login", "/suno/generate", "/auth/discord/verify"]);
const WINDOW_MS = 60_000;

export interface RateLimitDecision {
  allowed: boolean;
  retryAfterSeconds: number;
}

/** Fixed-window counter with a bounded number of tracked keys. */
export class FixedWindowRateLimiter {
  private readonly windows: BoundedTtlCache<string, { count: number; resetAt: number }>;

  constructor(
    private readonly limitPerWindow: number,
    private readonly windowMs: number = WINDOW_MS,
    private readonly now: () => number = Date.now,
    maxKeys = 10_000,
  ) {
    this.windows = new BoundedTtlCache(maxKeys, windowMs, now);
  }

  check(key: string): RateLimitDecision {
    if (this.limitPerWindow <= 0) return { allowed: true, retryAfterSeconds: 0 };
    const now = this.now();
    let entry = this.windows.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + this.windowMs };
      this.windows.set(key, entry);
    }
    entry.count += 1;
    if (entry.count <= this.limitPerWindow) {
      return { allowed: true, retryAfterSeconds: 0 };
    }
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
    };
  }
}

function parseLimit(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback;
}

export function apiRateLimitConfigFromEnv(
  env: Record<string, string | undefined> = process.env,
): { perMinute: number; sensitivePerMinute: number } {
  return {
    perMinute: parseLimit(env["API_RATE_LIMIT_PER_MINUTE"], DEFAULT_API_RATE_LIMIT_PER_MINUTE),
    sensitivePerMinute: parseLimit(
      env["API_RATE_LIMIT_SENSITIVE_PER_MINUTE"],
      DEFAULT_API_RATE_LIMIT_SENSITIVE_PER_MINUTE,
    ),
  };
}

/**
 * Express middleware mounted on /api (so req.path has no /api prefix).
 * Limits are read once at startup; set a limit to 0 to disable its tier.
 */
export function createApiRateLimit(
  env: Record<string, string | undefined> = process.env,
): (req: Request, res: Response, next: NextFunction) => void {
  const config = apiRateLimitConfigFromEnv(env);
  const globalLimiter = new FixedWindowRateLimiter(config.perMinute);
  const sensitiveLimiter = new FixedWindowRateLimiter(config.sensitivePerMinute);

  return (req, res, next) => {
    if (EXEMPT_PATHS.has(req.path)) return next();
    const ip = req.ip ?? req.socket.remoteAddress ?? "unknown";
    const decision = SENSITIVE_PATHS.has(req.path)
      ? sensitiveLimiter.check(ip)
      : globalLimiter.check(ip);
    if (decision.allowed) return next();
    res.setHeader("Retry-After", String(decision.retryAfterSeconds));
    res.status(429).json({ error: "rate_limited", retryAfterSeconds: decision.retryAfterSeconds });
  };
}
