import { Router, type IRouter } from "express";
import { getBotStats, getUptimeSeconds, getGroqCallCount, getUsageSnapshot, exceededUsageThresholds, exceededMonthlyUsageThresholds } from "../lib/bot-stats.js";
import { verifyJwt } from "../lib/jwt.js";
import { getGlobalEnabledCount, ALL_FEATURES } from "../lib/features-store.js";
import { getMonthlyUsage, getMonthlyUsageHistory } from "../lib/usage-monthly.js";

const router: IRouter = Router();

router.get("/stats", async (req, res) => {
  const auth  = req.headers["authorization"] ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  const payload = token ? verifyJwt(token) : null;
  if (!payload) { res.status(401).json({ error: "unauthorized" }); return; }

  const monthlyUsage = await getMonthlyUsage().catch(() => null);
  const stats = getBotStats();
  const botOnline = stats.botId !== "";

  res.json({
    // Legacy fields (keep for backwards compat)
    guildCount:    stats.guildCount,
    uptimeSeconds: getUptimeSeconds(),
    botTag:        stats.botTag,
    botAvatarUrl:  stats.botAvatarUrl,
    botId:         stats.botId,
    commandCount:  45,
    // Dashboard display fields
    botOnline,
    enabledCount:  getGlobalEnabledCount(),
    totalCount:    ALL_FEATURES.length,
    groqCalls:     getGroqCallCount(),
    // Per-session provider usage (counters only, reset on restart)
    usage:         getUsageSnapshot(),
    usageAlerts:   exceededUsageThresholds(),
    // Persisted current-month totals (null when MongoDB is unavailable)
    usageMonthly:  monthlyUsage,
    // Monthly counters at/over their USAGE_ALERT_MONTHLY_* threshold
    usageMonthlyAlerts: exceededMonthlyUsageThresholds(monthlyUsage),
    // Newest-first monthly totals, current month first (null without Mongo)
    usageMonthlyHistory: await getMonthlyUsageHistory(6).catch(() => null),
  });
});

export default router;
