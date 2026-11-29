import { getOnly, sendJson } from "../lib/vercel-api.js";

export default function handler(req, res) {
  return getOnly(req, res, async () => sendJson(res, [{
    market: "Indian Market (NSE)",
    benchmark: "^NSEI",
    currency: "INR",
    built_in_ticker_count: 50
  }]));
}

