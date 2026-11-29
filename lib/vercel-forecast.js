const TRADING_DAYS = 252;
const FORECAST_HORIZON = 21;
const PRIOR_ANNUAL_EXCESS_SD = 0.10;
const EWMA_DECAY = 0.94;
const MINIMUM_TRAINING_PRICES = 252;
const BOOTSTRAP_PATHS = 12000;
const BOOTSTRAP_BLOCK = 5;

const mean = (values) => values.length
  ? values.reduce((sum, value) => sum + value, 0) / values.length
  : Number.NaN;

function sampleVariance(values) {
  if (values.length < 2) return Number.NaN;
  const center = mean(values);
  return values.reduce((sum, value) => sum + (value - center) ** 2, 0) / (values.length - 1);
}

function quantile(values, probability) {
  if (!values.length) return Number.NaN;
  const sorted = values.slice().sort((a, b) => a - b);
  const index = Math.floor(Math.max(0, Math.min(1, probability)) * (sorted.length - 1));
  return sorted[index];
}

function estimateDrift(logReturns, annualRiskFreeRate) {
  if (!logReturns.length) return { daily: Number.NaN, dailyVolatility: Number.NaN, signalWeight: 0 };
  const rfDaily = Math.log1p(Math.max(-0.99, annualRiskFreeRate)) / TRADING_DAYS;
  const observedMean = mean(logReturns);
  const sampleVar = sampleVariance(logReturns);
  let longRunVariance = Number.isFinite(sampleVar) ? sampleVar : 0;
  const maxLag = Math.min(5, logReturns.length - 1);
  for (let lag = 1; lag <= maxLag; lag += 1) {
    let covariance = 0;
    for (let i = lag; i < logReturns.length; i += 1) {
      covariance += (logReturns[i] - observedMean) * (logReturns[i - lag] - observedMean);
    }
    covariance /= logReturns.length;
    const bartlett = 1 - lag / 6;
    longRunVariance += 2 * bartlett * covariance;
  }
  longRunVariance = Math.max(0, longRunVariance);
  const annualMeanSe = Math.sqrt(longRunVariance / logReturns.length) * TRADING_DAYS;
  const priorVariance = PRIOR_ANNUAL_EXCESS_SD ** 2;
  const signalWeight = priorVariance / (priorVariance + annualMeanSe ** 2);
  const daily = rfDaily + signalWeight * (observedMean - rfDaily);
  let ewmaVariance = Number.isFinite(sampleVar) ? sampleVar : 0;
  for (const value of logReturns) {
    const centered = value - observedMean;
    ewmaVariance = EWMA_DECAY * ewmaVariance + (1 - EWMA_DECAY) * centered ** 2;
  }
  return { daily, dailyVolatility: Math.sqrt(Math.max(0, ewmaVariance)), signalWeight };
}

function simpleReturns(prices) {
  const values = [];
  for (let i = 1; i < prices.length; i += 1) {
    values.push(prices[i].adjusted_close / prices[i - 1].adjusted_close - 1);
  }
  return values;
}

function logReturns(prices, endExclusive = prices.length) {
  const values = [];
  const end = Math.min(endExclusive, prices.length);
  for (let i = 1; i < end; i += 1) {
    const previous = prices[i - 1].adjusted_close;
    const current = prices[i].adjusted_close;
    if (previous > 0 && current > 0) values.push(Math.log(current / previous));
  }
  return values;
}

function seededRandom(ticker, length) {
  let seed = 2166136261;
  for (let i = 0; i < ticker.length; i += 1) seed = Math.imul(seed ^ ticker.charCodeAt(i), 16777619) >>> 0;
  seed = (seed ^ length) >>> 0;
  if (!seed) seed = 0x6d2b79f5;
  return () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 4294967296;
  };
}

function bootstrapMonthlyReturns(returns, dailyDrift, ticker) {
  if (returns.length < 2) return [];
  const random = seededRandom(ticker, returns.length);
  const historicalMean = mean(returns);
  const paths = new Array(BOOTSTRAP_PATHS);
  for (let path = 0; path < BOOTSTRAP_PATHS; path += 1) {
    let sum = 0;
    let sampled = 0;
    while (sampled < FORECAST_HORIZON) {
      const start = Math.floor(random() * returns.length);
      for (let offset = 0; offset < BOOTSTRAP_BLOCK && sampled < FORECAST_HORIZON; offset += 1, sampled += 1) {
        const index = (start + offset) % returns.length;
        sum += dailyDrift + returns[index] - historicalMean;
      }
    }
    paths[path] = sum;
  }
  return paths;
}

function safeRatio(numerator, denominator) {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || Math.abs(denominator) < 1e-12) {
    return Number.NaN;
  }
  return numerator / denominator;
}

function blankStock(stock, error = stock.error || "At least two closing prices are required.") {
  return {
    ticker: stock.ticker,
    status: "unavailable",
    error,
    observations: stock.prices.length,
    history_quality: "unavailable",
    current_price: null,
    cagr: null,
    prediction: "N/A",
    forecast_price: null,
    forecast_return: null,
    forecast_lower_price: null,
    forecast_upper_price: null,
    probability_positive: null,
    expected_return: null,
    return_signal_weight: null,
    volatility: null,
    historical_volatility: null,
    beta: null,
    downside_deviation: null,
    max_drawdown: null,
    var95_1m: null,
    cvar95_1m: null,
    worst_1m_loss: null,
    sharpe: null,
    sortino: null,
    treynor: null,
    jensen_alpha: null,
    r_squared: null,
    validation_mae_return: null,
    validation_mae_price: null,
    validation_bias_return: null,
    validation_count: 0,
    prices: [],
    validation: []
  };
}

export function analyzeStock(stock, benchmarkPrices, annualRiskFreeRate) {
  const prices = stock.prices || [];
  if (prices.length < 2) return blankStock(stock);

  const spot = prices.at(-1).adjusted_close;
  const logs = logReturns(prices);
  const simple = simpleReturns(prices);
  const drift = estimateDrift(logs, annualRiskFreeRate);
  const expectedReturn = Math.expm1(drift.daily * TRADING_DAYS);
  const historicalVariance = sampleVariance(simple);
  const forecastReturn = Math.expm1(drift.daily * FORECAST_HORIZON);
  const forecastPrice = spot * Math.exp(Math.max(-20, Math.min(20, drift.daily * FORECAST_HORIZON)));
  const bootstrap = bootstrapMonthlyReturns(logs, drift.daily, stock.ticker);
  const expectedLog = drift.daily * FORECAST_HORIZON;
  const lowReturn = quantile(bootstrap, 0.05);
  const highReturn = quantile(bootstrap, 0.95);
  const forecastLower = spot * Math.exp(Math.max(-20, Math.min(20, Math.min(lowReturn, expectedLog))));
  const forecastUpper = spot * Math.exp(Math.max(-20, Math.min(20, Math.max(highReturn, expectedLog))));

  let peak = prices[0].adjusted_close;
  let maxDrawdown = 0;
  for (const point of prices) {
    peak = Math.max(peak, point.adjusted_close);
    maxDrawdown = Math.max(maxDrawdown, 1 - point.adjusted_close / peak);
  }
  const dailyRiskFree = Math.expm1(Math.log1p(Math.max(-0.99, annualRiskFreeRate)) / TRADING_DAYS);
  const downsideSquares = simple.reduce((sum, value) => {
    const downside = Math.min(0, value - dailyRiskFree);
    return sum + downside * downside;
  }, 0);
  const downsideDeviation = Math.sqrt(downsideSquares / simple.length * TRADING_DAYS);
  const monthlyReturns = [];
  for (let i = FORECAST_HORIZON; i < prices.length; i += 1) {
    monthlyReturns.push(prices[i].adjusted_close / prices[i - FORECAST_HORIZON].adjusted_close - 1);
  }
  const cutoff = quantile(monthlyReturns, 0.05);
  const tail = monthlyReturns.filter((value) => value <= cutoff);
  const worstMonth = monthlyReturns.length ? Math.min(...monthlyReturns) : Number.NaN;

  const excessReturn = expectedReturn - annualRiskFreeRate;
  const volatility = drift.dailyVolatility * Math.sqrt(TRADING_DAYS);
  const initial = prices[0].adjusted_close;
  const cagrYears = simple.length / TRADING_DAYS;
  const cagr = cagrYears > 0 ? Math.expm1(Math.log(spot / initial) / cagrYears) : Number.NaN;

  const marketReturns = new Map();
  for (let i = 1; i < benchmarkPrices.length; i += 1) {
    const previous = benchmarkPrices[i - 1].adjusted_close;
    if (previous > 0) marketReturns.set(benchmarkPrices[i].date, benchmarkPrices[i].adjusted_close / previous - 1);
  }
  const pairedStock = [];
  const pairedMarket = [];
  for (let i = 1; i < prices.length; i += 1) {
    const market = marketReturns.get(prices[i].date);
    if (market !== undefined) {
      pairedStock.push(prices[i].adjusted_close / prices[i - 1].adjusted_close - 1);
      pairedMarket.push(market);
    }
  }
  let beta = Number.NaN;
  let jensenAlpha = Number.NaN;
  let rSquared = Number.NaN;
  let treynor = Number.NaN;
  if (pairedStock.length > 2) {
    const marketMean = mean(pairedMarket);
    const stockMean = mean(pairedStock);
    let covariance = 0;
    let marketVariance = 0;
    let stockVariance = 0;
    for (let i = 0; i < pairedStock.length; i += 1) {
      const x = pairedMarket[i] - marketMean;
      const y = pairedStock[i] - stockMean;
      covariance += x * y;
      marketVariance += x * x;
      stockVariance += y * y;
    }
    if (marketVariance > 1e-16) {
      beta = covariance / marketVariance;
      jensenAlpha = ((stockMean - dailyRiskFree) - beta * (marketMean - dailyRiskFree)) * TRADING_DAYS;
      if (stockVariance > 0) rSquared = Math.max(0, Math.min(1, covariance ** 2 / (marketVariance * stockVariance)));
      treynor = safeRatio(excessReturn, beta);
    }
  }

  const validation = [];
  const returnErrors = [];
  const priceErrors = [];
  let bias = 0;
  if (prices.length > MINIMUM_TRAINING_PRICES + FORECAST_HORIZON) {
    for (let origin = MINIMUM_TRAINING_PRICES - 1;
         origin + FORECAST_HORIZON < prices.length;
         origin += FORECAST_HORIZON) {
      const training = logReturns(prices, origin + 1);
      const estimate = estimateDrift(training, annualRiskFreeRate);
      if (!Number.isFinite(estimate.daily)) continue;
      const start = prices[origin];
      const actual = prices[origin + FORECAST_HORIZON];
      const predicted = start.adjusted_close * Math.exp(Math.max(-20, Math.min(20, estimate.daily * FORECAST_HORIZON)));
      const predictedReturn = predicted / start.adjusted_close - 1;
      const actualReturn = actual.adjusted_close / start.adjusted_close - 1;
      const error = actualReturn - predictedReturn;
      validation.push({
        origin_date: start.date,
        target_date: actual.date,
        predicted_price: predicted,
        actual_price: actual.adjusted_close,
        deviation: actual.adjusted_close - predicted,
        deviation_percent: predicted > 0 ? (actual.adjusted_close - predicted) / predicted : 0,
        predicted_return: predictedReturn,
        actual_return: actualReturn
      });
      returnErrors.push(Math.abs(error));
      priceErrors.push(Math.abs(actual.adjusted_close - predicted));
      bias += error;
    }
  }

  const finite = (value) => Number.isFinite(value) ? value : null;
  const prediction = forecastReturn > 0.005 ? "UP" : forecastReturn < -0.005 ? "DOWN" : "FLAT";
  const historyQuality = prices.length < MINIMUM_TRAINING_PRICES
    ? "short history"
    : validation.length === 0
      ? "not validated"
      : validation.length < 12
        ? "limited validation"
        : "walk-forward validated";
  return {
    ticker: stock.ticker,
    status: "ready",
    error: stock.error || "",
    observations: prices.length,
    history_quality: historyQuality,
    current_price: finite(spot),
    cagr: finite(cagr),
    prediction,
    forecast_price: finite(forecastPrice),
    forecast_return: finite(forecastReturn),
    forecast_lower_price: finite(forecastLower),
    forecast_upper_price: finite(forecastUpper),
    probability_positive: finite(bootstrap.filter((value) => value > 0).length / bootstrap.length),
    expected_return: finite(expectedReturn),
    return_signal_weight: finite(drift.signalWeight),
    volatility: finite(volatility),
    historical_volatility: finite(Math.sqrt(Math.max(0, historicalVariance * TRADING_DAYS))),
    beta: finite(beta),
    downside_deviation: finite(downsideDeviation),
    max_drawdown: finite(maxDrawdown),
    var95_1m: monthlyReturns.length ? finite(Math.max(0, -cutoff)) : null,
    cvar95_1m: monthlyReturns.length ? finite(Math.max(0, -(tail.length ? mean(tail) : cutoff))) : null,
    worst_1m_loss: monthlyReturns.length ? finite(Math.max(0, -worstMonth)) : null,
    sharpe: finite(safeRatio(excessReturn, volatility)),
    sortino: finite(safeRatio(excessReturn, downsideDeviation)),
    treynor: finite(treynor),
    jensen_alpha: finite(jensenAlpha),
    r_squared: finite(rSquared),
    validation_mae_return: returnErrors.length ? finite(mean(returnErrors)) : null,
    validation_mae_price: priceErrors.length ? finite(mean(priceErrors)) : null,
    validation_bias_return: returnErrors.length ? finite(bias / returnErrors.length) : null,
    validation_count: validation.length,
    prices: prices.slice(-126).map((point) => ({ date: point.date, price: point.adjusted_close })),
    validation
  };
}

