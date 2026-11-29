import { historyFor, loadStockSnapshot } from "../lib/vercel-market.js";
import { getOnly, periodOf, sendJson, tickerOf, universeOf } from "../lib/vercel-api.js";

export default function handler(req, res) {
  return getOnly(req, res, async () => {
    const period = periodOf(req);
    const snapshot = await loadStockSnapshot(period, universeOf(req), tickerOf(req));
    const stock = snapshot?.stocks[0];
    if (!stock) return sendJson(res, { error: "Ticker is not in the selected NSE universe." }, 404);
    sendJson(res, historyFor(stock, snapshot));
  });
}
