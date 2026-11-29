import { analyzeStock } from "./vercel-forecast.js";

const FALLBACK_TICKERS = [
  "ADANIENT.NS", "ADANIPORTS.NS", "APOLLOHOSP.NS", "ASIANPAINT.NS",
  "AXISBANK.NS", "BAJAJ-AUTO.NS", "BAJAJFINSV.NS", "BAJFINANCE.NS",
  "BEL.NS", "BHARTIARTL.NS", "BSE.NS", "CIPLA.NS", "COALINDIA.NS",
  "DRREDDY.NS", "EICHERMOT.NS", "ETERNAL.NS", "GRASIM.NS",
  "HCLTECH.NS", "HDFCBANK.NS", "HDFCLIFE.NS", "HINDALCO.NS",
  "HINDUNILVR.NS", "ICICIBANK.NS", "INDIGO.NS", "INFY.NS", "ITC.NS",
  "JIOFIN.NS", "JSWSTEEL.NS", "KOTAKBANK.NS", "LT.NS", "M&M.NS",
  "MARUTI.NS", "MAXHEALTH.NS", "NESTLEIND.NS", "NTPC.NS", "ONGC.NS",
  "POWERGRID.NS", "RELIANCE.NS", "SBILIFE.NS", "SBIN.NS",
  "SHRIRAMFIN.NS", "SUNPHARMA.NS", "TATACONSUM.NS", "TATASTEEL.NS",
  "TCS.NS", "TECHM.NS", "TITAN.NS", "TMPV.NS", "TRENT.NS",
  "ULTRACEMCO.NS"
];

const CACHE_MS = 20 * 60 * 1000;
const snapshotCache = new Map();
const snapshotJobs = new Map();

function csvFields(line) {
  const fields = [];
  let value = "";
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') {
        value += '"';
        i += 1;
      } else {
        quoted = !quoted;
      }
    } else if (ch === "," && !quoted) {
      fields.push(value.trim());
      value = "";
    } else {
      value += ch;
    }
  }
  fields.push(value.trim());
  return fields;
}

function parseConstituents(csv) {
  const lines = csv.replace(/^\uFEFF/, "").split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) return [];
  const headers = csvFields(lines[0]).map((value) => value.toLowerCase());
  const symbolIndex = headers.indexOf("symbol");
  if (symbolIndex < 0) return [];
  const symbols = [];
  for (const line of lines.slice(1)) {
    const fields = csvFields(line);
    const symbol = (fields[symbolIndex] || "").trim().toUpperCase();
    if (!symbol || /[^A-Z0-9&_-]/.test(symbol)) continue;
    const ticker = `${symbol}.NS`;
    if (!symbols.includes(ticker)) symbols.push(ticker);
  }
  return symbols.length === 50 ? symbols : [];
}

async function fetchText(url, options = {}, timeoutMs = 9000) {
  const response = await fetch(url, {
    ...options,
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!response.ok) throw new Error(`Provider responded with HTTP ${response.status}.`);
  return response.text();
}

async function downloadHistory(ticker, period) {
  try {
    const url = new URL(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}`);
    url.searchParams.set("range", period);
    url.searchParams.set("interval", "1d");
    url.searchParams.set("events", "div,splits");
    const text = await fetchText(url, {
      headers: { "User-Agent": "FinProNSE/1.0 (historical research dashboard)" }
    });
    const document = JSON.parse(text);
    const result = document?.chart?.result?.[0];
    if (!result?.timestamp || !result?.indicators?.quote?.[0]?.close) {
      const message = document?.chart?.error?.description;
      throw new Error(message || "No historical prices returned for this symbol.");
    }
    const timestamps = result.timestamp;
    const closes = result.indicators.quote[0].close;
    const adjusted = result.indicators.adjclose?.[0]?.adjclose;
    const prices = [];
    for (let i = 0; i < timestamps.length && i < closes.length; i += 1) {
      const candidate = Number(adjusted?.[i] ?? closes[i]);
      if (!Number.isFinite(candidate) || candidate <= 0) continue;
      const timestamp = Number(timestamps[i]);
      prices.push({
        timestamp,
        date: new Date(timestamp * 1000).toISOString().slice(0, 10),
        adjusted_close: candidate
      });
    }
    if (!prices.length) throw new Error("No valid adjusted closing prices were available.");
    return { ticker, prices, error: "" };
  } catch (error) {
    return { ticker, prices: [], error: error?.message || "Market data request failed." };
  }
}

async function mapLimit(items, limit, mapper) {
  const output = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      output[index] = await mapper(items[index], index);
    }
  });
  await Promise.all(workers);
  return output;
}

async function downloadSnapshot(period) {
  let tickers = [];
  let universeWarning = "";
  try {
    const csv = await fetchText("https://www.niftyindices.com/IndexConstituent/ind_nifty50list.csv", {
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; FinProNSE/1.0)",
        Referer: "https://www.niftyindices.com/"
      }
    });
    tickers = parseConstituents(csv);
  } catch {
    tickers = [];
  }
  if (tickers.length !== 50) {
    tickers = FALLBACK_TICKERS;
    universeWarning = "The official NIFTY 50 constituent list could not be retrieved; using the built-in 50-symbol list.";
  }

  const [benchmark, stocks] = await Promise.all([
    downloadHistory("^NSEI", period),
    mapLimit(tickers, 10, (ticker) => downloadHistory(ticker, period))
  ]);
  if (!benchmark.prices.length) {
    universeWarning = "NIFTY benchmark data could not be loaded. Forecasts may be available, but beta and market-relative metrics will be blank.";
  }
  return {
    market: "Indian Market (NSE)",
    benchmark: "^NSEI",
    period,
    benchmark_prices: benchmark.prices,
    stocks,
    universe_warning: universeWarning
  };
}

export async function loadSnapshot(period) {
  const cached = snapshotCache.get(period);
  if (cached && Date.now() - cached.created < CACHE_MS) return cached.snapshot;
  if (snapshotJobs.has(period)) return snapshotJobs.get(period);
  const job = downloadSnapshot(period)
    .then((snapshot) => {
      snapshotCache.set(period, { created: Date.now(), snapshot });
      return snapshot;
    })
    .finally(() => snapshotJobs.delete(period));
  snapshotJobs.set(period, job);
  return job;
}

export function screenSnapshot(snapshot, annualRiskFreeRate) {
  return {
    market: snapshot.market,
    benchmark: snapshot.benchmark,
    period: snapshot.period,
    annual_risk_free_rate: annualRiskFreeRate,
    count: snapshot.stocks.length,
    stocks: snapshot.stocks.map((stock) => analyzeStock(stock, snapshot.benchmark_prices, annualRiskFreeRate)),
    universe_warning: snapshot.universe_warning
  };
}

export function findStock(snapshot, ticker) {
  const normalized = ticker.toUpperCase();
  return snapshot.stocks.find((stock) => stock.ticker.toUpperCase() === normalized) || null;
}

export function historyFor(stock, snapshot) {
  return {
    ticker: stock.ticker,
    period: snapshot.period,
    prices: stock.prices.map((point) => ({ date: point.date, price: point.adjusted_close })),
    benchmark: snapshot.benchmark_prices.map((point) => ({ date: point.date, price: point.adjusted_close })),
    error: stock.error
  };
}


