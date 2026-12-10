import { Router, type IRouter } from "express";
import { HealthCheckResponse } from "@workspace/api-zod";
import { buildHealthPayload } from "../lib/health-status.js";

const router: IRouter = Router();

router.get("/healthz", (_req, res) => {
  const payload = buildHealthPayload();
  HealthCheckResponse.parse({ status: payload.status });
  res.json(payload);
});

export default router;
