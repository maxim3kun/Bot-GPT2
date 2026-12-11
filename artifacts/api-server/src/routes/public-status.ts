import { Router, type IRouter } from "express";
import { buildPublicStatus } from "../lib/public-status.js";

const router: IRouter = Router();

// Public aggregate status consumed by www.maximegpt.com (live pill +
// invite button). Covered by the global /api rate limit; no auth, and
// the payload carries no private data (see lib/public-status.ts).
router.get("/public-status", (_req, res) => {
  res.set("Cache-Control", "public, max-age=30");
  res.json(buildPublicStatus());
});

export default router;
