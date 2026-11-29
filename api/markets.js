import { getOnly, sendJson } from "../lib/vercel-api.js";

export default function handler(req, res) {
  return getOnly(req, res, async () => sendJson(res, [
    { market: "Indian Market (NSE)", universe: "nifty50", benchmark: "^NSEI", currency: "INR", constituent_count: 50 },
    { market: "Indian Market (NSE)", universe: "nifty500", benchmark: "^CRSLDX", currency: "INR", constituent_count: 500 },
    { market: "Indian Market (NSE)", universe: "nse_all", benchmark: "^CRSLDX", currency: "INR", constituent_count: null, dynamic_constituent_count: true },
    { market: "Indian Market (NSE)", universe: "nse_other", benchmark: "^CRSLDX", currency: "INR", constituent_count: null, dynamic_constituent_count: true }
  ]));
}
