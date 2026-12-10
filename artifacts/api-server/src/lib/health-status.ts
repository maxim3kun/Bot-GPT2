// Payload for GET /api/healthz.
//
// The endpoint used to return a bare { status: "ok" }, which proves the
// HTTP server answers but nothing about the process behind it. Adding
// uptime and memory makes a wedged or freshly-restarted instance visible
// from the health check alone, without exposing anything sensitive.
export interface HealthPayload {
  status: "ok";
  uptimeSeconds: number;
  memoryRssMb: number;
}

export function buildHealthPayload(
  uptimeSeconds: number = process.uptime(),
  rssBytes: number = process.memoryUsage().rss,
): HealthPayload {
  return {
    status: "ok",
    uptimeSeconds: Math.max(0, Math.floor(uptimeSeconds)),
    memoryRssMb: Math.max(0, Math.round(rssBytes / (1024 * 1024))),
  };
}
