import { findStock, loadSnapshot } from "../lib/vercel-market.js";
import { analyzeStock } from "../lib/vercel-forecast.js";
import { getOnly, numberOf, periodOf, sendJson, tickerOf } from "../lib/vercel-api.js";

export default function handler(req, res) {
  return getOnly(req, res, async () => {
    const period = periodOf(req);
    const ticker = tickerOf(req);
    const annualRiskFreeRate = numberOf(req, "risk_free_rate", 0.072, -0.10, 0.30);
    const snapshot = await loadSnapshot(period);
    const stock = findStock(snapshot, ticker);
    if (!stock) return sendJson(res, { error: "Ticker is not in the NSE-50 universe." }, 404);
    sendJson(res, analyzeStock(stock, snapshot.benchmark_prices, annualRiskFreeRate));
  });
}

