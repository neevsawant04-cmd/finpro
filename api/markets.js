import { getOnly, sendJson } from "../lib/vercel-api.js";

export default function handler(req, res) {
  return getOnly(req, res, async () => sendJson(res, [
    { market: "Indian Market (NSE)", universe: "nifty50", benchmark: "^NSEI", currency: "INR", constituent_count: 50 },
    { market: "Indian Market (NSE)", universe: "nifty500", benchmark: "^CRSLDX", currency: "INR", constituent_count: 500 }
  ]));
}
