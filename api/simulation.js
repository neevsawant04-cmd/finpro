import { loadStockSnapshot } from "../lib/vercel-market.js";
import { getOnly, numberOf, periodOf, sendJson, tickerOf, universeOf } from "../lib/vercel-api.js";
import { simulateVolatilityControl } from "../lib/vercel-simulation.js";

export default function handler(req, res) {
  return getOnly(req, res, async () => {
    const period = periodOf(req);
    const ticker = tickerOf(req);
    const universe = universeOf(req);
    const annualRiskFreeRate = numberOf(req, "risk_free_rate", 0.072, -0.10, 0.30);
    const targetVolatility = numberOf(req, "target_volatility", 0.15, 0.05, 0.40);
    const transactionCostBps = numberOf(req, "cost_bps", 10, 0, 1000);
    const snapshot = await loadStockSnapshot(period, universe, ticker);
    const stock = snapshot?.stocks[0];
    if (!stock) return sendJson(res, { error: "Ticker is not in the selected NSE universe." }, 404);
    sendJson(res, simulateVolatilityControl(stock, snapshot, annualRiskFreeRate, targetVolatility, transactionCostBps));
  });
}
