import { getOnly, sendJson } from "../lib/vercel-api.js";

export default function handler(req, res) {
  return getOnly(req, res, async () => sendJson(res, { status: "ok", runtime: "Vercel Node.js Functions" }));
}

