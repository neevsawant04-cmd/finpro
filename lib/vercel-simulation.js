const TRADING_DAYS = 252;
const LOOKBACK = 63;

function sampleVariance(values) {
  if (values.length < 2) return 0;
  const center = values.reduce((sum, value) => sum + value, 0) / values.length;
  return values.reduce((sum, value) => sum + (value - center) ** 2, 0) / (values.length - 1);
}

export function simulateVolatilityControl(stock, snapshot, annualRiskFreeRate, targetVolatility, transactionCostBps) {
  const marketDaily = new Map();
  const benchmark = snapshot.benchmark_prices;
  for (let i = 1; i < benchmark.length; i += 1) {
    const previous = benchmark[i - 1].adjusted_close;
    if (previous > 0) marketDaily.set(benchmark[i].date, benchmark[i].adjusted_close / previous - 1);
  }

  const returns = [];
  const dates = [];
  const benchmarkReturns = [];
  for (let i = 1; i < stock.prices.length; i += 1) {
    const marketReturn = marketDaily.get(stock.prices[i].date);
    if (marketReturn === undefined) continue;
    dates.push(stock.prices[i].date);
    returns.push(stock.prices[i].adjusted_close / stock.prices[i - 1].adjusted_close - 1);
    benchmarkReturns.push(marketReturn);
  }
  if (returns.length <= LOOKBACK + 1) {
    const error = new Error("Not enough aligned history for the simulation warm-up.");
    error.statusCode = 422;
    throw error;
  }

  const strategyWealth = [1];
  const stockWealth = [1];
  const marketWealth = [1];
  const wealth = [];
  const exposures = [];
  const dailyRiskFree = Math.expm1(Math.log1p(annualRiskFreeRate) / TRADING_DAYS);
  const cost = transactionCostBps / 10000;
  const target = Math.max(0.01, Math.min(1, targetVolatility));
  let previousExposure = 0;
  let totalTurnover = 0;

  for (let i = LOOKBACK; i < returns.length; i += 1) {
    const annualVolatility = Math.sqrt(Math.max(0, sampleVariance(returns.slice(i - LOOKBACK, i)) * TRADING_DAYS));
    const exposure = annualVolatility > 1e-9 ? Math.max(0, Math.min(1, target / annualVolatility)) : 1;
    const turnover = Math.abs(exposure - previousExposure);
    const strategyReturn = exposure * returns[i] + (1 - exposure) * dailyRiskFree - turnover * cost;
    strategyWealth.push(strategyWealth.at(-1) * (1 + strategyReturn));
    stockWealth.push(stockWealth.at(-1) * (1 + returns[i] - (i === LOOKBACK ? cost : 0)));
    marketWealth.push(marketWealth.at(-1) * (1 + benchmarkReturns[i] - (i === LOOKBACK ? cost : 0)));
    exposures.push({ date: dates[i], exposure });
    totalTurnover += turnover;
    previousExposure = exposure;
    wealth.push({
      date: dates[i],
      risk_control: strategyWealth.at(-1),
      buy_hold_stock: stockWealth.at(-1),
      buy_hold_nifty: marketWealth.at(-1)
    });
  }

  strategyWealth[strategyWealth.length - 1] *= 1 - previousExposure * cost;
  if (wealth.length) wealth[wealth.length - 1].risk_control = strategyWealth.at(-1);
  totalTurnover += previousExposure;
  const finalValue = strategyWealth.at(-1);
  const cagr = finalValue > 0 ? Math.pow(finalValue, TRADING_DAYS / strategyWealth.length) - 1 : null;
  let peak = strategyWealth[0];
  let maxDrawdown = 0;
  for (const value of strategyWealth) {
    peak = Math.max(peak, value);
    maxDrawdown = Math.max(maxDrawdown, 1 - value / peak);
  }

  return {
    ticker: stock.ticker,
    summary: {
      strategy_total_return: finalValue - 1,
      strategy_cagr: cagr,
      strategy_max_drawdown: maxDrawdown,
      stock_buy_hold_return: stockWealth.at(-1) - 1,
      nifty_buy_hold_return: marketWealth.at(-1) - 1,
      estimated_turnover: totalTurnover,
      estimated_cost_drag: totalTurnover * cost,
      target_volatility: target
    },
    wealth,
    exposure: exposures
  };
}


