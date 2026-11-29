import { findStock, historyFor, loadSnapshot } from "../lib/vercel-market.js";
import { getOnly, periodOf, sendJson, tickerOf } from "../lib/vercel-api.js";

export default function handler(req, res) {
  return getOnly(req, res, async () => {
    const period = periodOf(req);
    const snapshot = await loadSnapshot(period);
    const stock = findStock(snapshot, tickerOf(req));
    if (!stock) return sendJson(res, { error: "Ticker is not in the NSE-50 universe." }, 404);
    sendJson(res, historyFor(stock, snapshot));
  });
}

