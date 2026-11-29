import { getOnly, integerOf, numberOf, periodOf, sendJson, universeOf } from "../lib/vercel-api.js";
import { loadSnapshot, screenSnapshot } from "../lib/vercel-market.js";

export default function handler(req, res) {
  return getOnly(req, res, async () => {
    const period = periodOf(req);
    const universe = universeOf(req);
    const defaultPageSize = universe === "nifty50" ? 50 : 25;
    const page = integerOf(req, "page", 1, 1, 1000);
    const pageSize = integerOf(req, "page_size", defaultPageSize, 1, 50);
    const annualRiskFreeRate = numberOf(req, "risk_free_rate", 0.072, -0.10, 0.30);
    const snapshot = await loadSnapshot(period, universe, page, pageSize);
    sendJson(res, screenSnapshot(snapshot, annualRiskFreeRate));
  });
}
