import { getOnly, numberOf, periodOf, sendJson } from "../lib/vercel-api.js";
import { loadSnapshot, screenSnapshot } from "../lib/vercel-market.js";

export default function handler(req, res) {
  return getOnly(req, res, async () => {
    const period = periodOf(req);
    const annualRiskFreeRate = numberOf(req, "risk_free_rate", 0.072, -0.10, 0.30);
    const snapshot = await loadSnapshot(period);
    sendJson(res, screenSnapshot(snapshot, annualRiskFreeRate));
  });
}

