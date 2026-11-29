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
const UNIVERSE_CACHE_MS = 12 * 60 * 60 * 1000;
const snapshotCache = new Map();
const snapshotJobs = new Map();
const historyCache = new Map();
const historyJobs = new Map();
const universeCache = new Map();
const universeJobs = new Map();
const UNIVERSES = {
  nifty50: {
    label: "NIFTY 50",
    benchmark: "^NSEI",
    csv: "https://www.niftyindices.com/IndexConstituent/ind_nifty50list.csv",
    minimum: 50,
    maximum: 50
  },
  nifty500: {
    label: "NIFTY 500",
    benchmark: "^CRSLDX",
    csv: "https://www.niftyindices.com/IndexConstituent/ind_nifty500list.csv",
    minimum: 450,
    maximum: 550
  },
  nse_all: {
    label: "All NSE equity-segment symbols",
    benchmark: "^CRSLDX",
    csv: "https://nsearchives.nseindia.com/content/equities/EQUITY_L.csv",
    extraCsv: "https://nsearchives.nseindia.com/emerge/corporates/content/SME_EQUITY_L.csv",
    minimum: 1000,
    maximum: 5000
  },
  nse_other: {
    label: "Other NSE symbols (outside NIFTY 500)",
    benchmark: "^CRSLDX"
  }
};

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

function parseConstituents(csv, minimum, maximum) {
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
  return symbols.length >= minimum && symbols.length <= maximum ? symbols : [];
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

async function loadUniverse(universeId) {
  const cached = universeCache.get(universeId);
  if (cached && Date.now() - cached.created < UNIVERSE_CACHE_MS) return cached.value;
  if (universeJobs.has(universeId)) return universeJobs.get(universeId);
  const job = (async () => {
    const definition = UNIVERSES[universeId];
    if (universeId === "nse_other") {
      const [all, nifty500] = await Promise.all([
        loadUniverse("nse_all"), loadUniverse("nifty500")
      ]);
      const members = new Set(nifty500.tickers);
      const tickers = all.tickers.filter((ticker) => !members.has(ticker));
      if (!tickers.length) {
        const error = new Error("No NSE symbols outside NIFTY 500 could be loaded.");
        error.statusCode = 503;
        throw error;
      }
      return { tickers, warning: all.warning };
    }
    let tickers = [];
    let warning = "";
    try {
      const csv = await fetchText(definition.csv, {
        headers: {
          "User-Agent": "Mozilla/5.0 (compatible; FinProNSE/1.0)",
          Referer: universeId === "nse_all" ? "https://www.nseindia.com/" : "https://www.niftyindices.com/"
        }
      });
      tickers = parseConstituents(csv, definition.minimum, definition.maximum);
    } catch {
      tickers = [];
    }
    if (universeId === "nse_all" && tickers.length && definition.extraCsv) {
      try {
        const csv = await fetchText(definition.extraCsv, {
          headers: {
            "User-Agent": "Mozilla/5.0 (compatible; FinProNSE/1.0)",
            Referer: "https://www.nseindia.com/"
          }
        });
        const smeTickers = parseConstituents(csv, 0, definition.maximum);
        const symbols = new Set(tickers);
        for (const ticker of smeTickers) symbols.add(ticker);
        tickers = Array.from(symbols);
      } catch {
        warning = "The NSE main-board list loaded, but the separate SME symbol list was unavailable.";
      }
    }
    if (tickers.length) return { tickers, warning };
    if (universeId === "nifty50") {
      return {
        tickers: FALLBACK_TICKERS,
        warning: "The official NIFTY 50 list could not be retrieved; using the built-in 50-symbol fallback."
      };
    }
    const error = new Error(`The official ${definition.label} list could not be loaded. Retry or choose another universe.`);
    error.statusCode = 503;
    throw error;
  })()
    .then((value) => {
      universeCache.set(universeId, { created: Date.now(), value });
      return value;
    })
    .finally(() => universeJobs.delete(universeId));
  universeJobs.set(universeId, job);
  return job;
}

async function loadHistory(ticker, period) {
  const key = `${ticker}|${period}`;
  const cached = historyCache.get(key);
  if (cached && Date.now() - cached.created < CACHE_MS) return cached.history;
  if (historyJobs.has(key)) return historyJobs.get(key);
  const job = downloadHistory(ticker, period)
    .then((history) => {
      historyCache.set(key, { created: Date.now(), history });
      return history;
    })
    .finally(() => historyJobs.delete(key));
  historyJobs.set(key, job);
  return job;
}

async function downloadSnapshot(period, universeId, page, pageSize) {
  const definition = UNIVERSES[universeId];
  const universe = await loadUniverse(universeId);
  const totalPages = Math.max(1, Math.ceil(universe.tickers.length / pageSize));
  if (page > totalPages) {
    const error = new Error(`page must be between 1 and ${totalPages} for ${definition.label}.`);
    error.statusCode = 400;
    throw error;
  }
  const start = (page - 1) * pageSize;
  const tickers = universe.tickers.slice(start, start + pageSize);
  const [benchmark, stocks] = await Promise.all([
    loadHistory(definition.benchmark, period),
    mapLimit(tickers, 10, (ticker) => loadHistory(ticker, period))
  ]);
  let warning = universe.warning;
  if (!benchmark.prices.length) {
    const message = `${definition.label} benchmark data could not be loaded. Forecasts may be available, but beta and market-relative metrics will be blank.`;
    warning = warning ? `${warning} ${message}` : message;
  }
  return {
    market: "Indian Market (NSE)",
    benchmark: definition.benchmark,
    period,
    universe: universeId,
    universe_label: definition.label,
    universe_count: universe.tickers.length,
    page,
    page_size: pageSize,
    total_pages: totalPages,
    benchmark_prices: benchmark.prices,
    stocks,
    universe_warning: warning
  };
}

export async function loadSnapshot(period, universeId = "nifty500", page = 1, pageSize = 25) {
  const safePageSize = Math.max(1, Math.min(50, Math.trunc(pageSize)));
  const safePage = Math.max(1, Math.trunc(page));
  const key = `${period}|${universeId}|${safePage}|${safePageSize}`;
  const cached = snapshotCache.get(key);
  if (cached && Date.now() - cached.created < CACHE_MS) return cached.snapshot;
  if (snapshotJobs.has(key)) return snapshotJobs.get(key);
  const job = downloadSnapshot(period, universeId, safePage, safePageSize)
    .then((snapshot) => {
      snapshotCache.set(key, { created: Date.now(), snapshot });
      return snapshot;
    })
    .finally(() => snapshotJobs.delete(key));
  snapshotJobs.set(key, job);
  return job;
}

export async function loadStockSnapshot(period, universeId, ticker) {
  const definition = UNIVERSES[universeId];
  const universe = await loadUniverse(universeId);
  const normalized = ticker.toUpperCase();
  const match = universe.tickers.find((value) => value.toUpperCase() === normalized);
  if (!match) return null;
  const [benchmark, stock] = await Promise.all([
    loadHistory(definition.benchmark, period),
    loadHistory(match, period)
  ]);
  return {
    market: "Indian Market (NSE)",
    benchmark: definition.benchmark,
    period,
    universe: universeId,
    universe_label: definition.label,
    universe_count: universe.tickers.length,
    page: 1,
    page_size: 1,
    total_pages: universe.tickers.length,
    benchmark_prices: benchmark.prices,
    stocks: [stock],
    universe_warning: universe.warning
  };
}

export function screenSnapshot(snapshot, annualRiskFreeRate) {
  return {
    market: snapshot.market,
    benchmark: snapshot.benchmark,
    period: snapshot.period,
    universe: snapshot.universe,
    universe_label: snapshot.universe_label,
    universe_count: snapshot.universe_count,
    page: snapshot.page,
    page_size: snapshot.page_size,
    total_pages: snapshot.total_pages,
    annual_risk_free_rate: annualRiskFreeRate,
    count: snapshot.universe_count,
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

