export function queryOf(req, key, fallback = undefined) {
  try {
    const value = new URL(req.url, "http://localhost").searchParams.get(key);
    return value === null ? fallback : value;
  } catch {
    return fallback;
  }
}

export function numberOf(req, key, fallback, lower, upper) {
  const raw = queryOf(req, key);
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.max(lower, Math.min(upper, value));
}

export function periodOf(req) {
  const period = queryOf(req, "period", "5y");
  if (!["1y", "3y", "5y"].includes(period)) {
    const error = new Error("period must be 1y, 3y, or 5y");
    error.statusCode = 400;
    throw error;
  }
  return period;
}

export function universeOf(req) {
  const universe = String(queryOf(req, "universe", "nifty500")).toLowerCase();
  if (!["nifty50", "nifty500", "nse_all", "nse_other"].includes(universe)) {
    const error = new Error("universe must be nifty50, nifty500, nse_all, or nse_other");
    error.statusCode = 400;
    throw error;
  }
  return universe;
}

export function integerOf(req, key, fallback, lower, upper) {
  const value = numberOf(req, key, fallback, lower, upper);
  return Math.trunc(value);
}

export function tickerOf(req) {
  let ticker = req.query?.ticker;
  if (Array.isArray(ticker)) ticker = ticker[0];
  if (!ticker) {
    const segments = new URL(req.url, "http://localhost").pathname.split("/").filter(Boolean);
    ticker = segments.at(-1) || "";
  }
  try {
    return decodeURIComponent(String(ticker)).toUpperCase();
  } catch {
    return String(ticker).toUpperCase();
  }
}

export function sendJson(res, payload, statusCode = 200) {
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", statusCode >= 400
    ? "no-store"
    : "public, s-maxage=1200, stale-while-revalidate=600");
  res.end(JSON.stringify(payload));
}

export async function getOnly(req, res, callback) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    sendJson(res, { error: "Only GET requests are supported." }, 405);
    return;
  }
  try {
    await callback();
  } catch (error) {
    const status = Number.isInteger(error?.statusCode) ? error.statusCode : 502;
    sendJson(res, { error: error?.message || "The market data request failed." }, status);
  }
}

