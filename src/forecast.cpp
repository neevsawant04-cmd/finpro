#include "finpro/forecast.hpp"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <map>
#include <numeric>
#include <random>
#include <string>
#include <unordered_map>
#include <utility>

namespace finpro {
namespace {

using json = nlohmann::json;
constexpr double kPriorAnnualExcessSd = 0.10;
constexpr double kEwmaDecay = 0.94;
constexpr std::size_t kMinimumTrainingPrices = 252;
constexpr std::size_t kBootstrapPaths = 12000;
constexpr std::size_t kBootstrapBlock = 5;

double mean(const std::vector<double>& values) {
  if (values.empty()) return std::numeric_limits<double>::quiet_NaN();
  return std::accumulate(values.begin(), values.end(), 0.0) /
         static_cast<double>(values.size());
}

double sample_variance(const std::vector<double>& values) {
  if (values.size() < 2) return std::numeric_limits<double>::quiet_NaN();
  const auto center = mean(values);
  double sum = 0.0;
  for (const auto value : values) sum += (value - center) * (value - center);
  return sum / static_cast<double>(values.size() - 1);
}

double quantile(std::vector<double> values, double probability) {
  if (values.empty()) return std::numeric_limits<double>::quiet_NaN();
  const auto index = static_cast<std::size_t>(
      std::clamp(probability, 0.0, 1.0) * static_cast<double>(values.size() - 1));
  std::nth_element(values.begin(), values.begin() + static_cast<std::ptrdiff_t>(index),
                   values.end());
  return values[index];
}

struct DriftEstimate {
  double daily{};
  double daily_volatility{};
  double signal_weight{};
};

DriftEstimate estimate_drift(const std::vector<double>& log_returns,
                             double annual_risk_free_rate) {
  if (log_returns.empty()) {
    return {std::numeric_limits<double>::quiet_NaN(),
            std::numeric_limits<double>::quiet_NaN(), 0.0};
  }
  const double rf_daily = std::log1p(std::max(-0.99, annual_risk_free_rate)) /
                          static_cast<double>(kTradingDays);
  const double observed_mean = mean(log_returns);
  const double sample_var = sample_variance(log_returns);

  // Newey-West HAC uncertainty with five lags lowers the signal weight when
  // daily returns show serial dependence.
  double long_run_var = std::isfinite(sample_var) ? sample_var : 0.0;
  const auto center = observed_mean;
  const std::size_t max_lag = std::min<std::size_t>(5, log_returns.size() - 1);
  for (std::size_t lag = 1; lag <= max_lag; ++lag) {
    double covariance = 0.0;
    for (std::size_t i = lag; i < log_returns.size(); ++i)
      covariance += (log_returns[i] - center) * (log_returns[i - lag] - center);
    covariance /= static_cast<double>(log_returns.size());
    const double bartlett = 1.0 - static_cast<double>(lag) / 6.0;
    long_run_var += 2.0 * bartlett * covariance;
  }
  long_run_var = std::max(0.0, long_run_var);
  const double annual_mean_se = std::sqrt(long_run_var /
      static_cast<double>(log_returns.size())) * static_cast<double>(kTradingDays);
  const double prior_var = kPriorAnnualExcessSd * kPriorAnnualExcessSd;
  const double weight = prior_var / (prior_var + annual_mean_se * annual_mean_se);
  const double excess_mean = observed_mean - rf_daily;
  const double daily_drift = rf_daily + weight * excess_mean;

  double ewma_variance = std::isfinite(sample_var) ? sample_var : 0.0;
  for (const auto value : log_returns) {
    const double centered = value - observed_mean;
    ewma_variance = kEwmaDecay * ewma_variance +
                    (1.0 - kEwmaDecay) * centered * centered;
  }
  return {daily_drift, std::sqrt(std::max(0.0, ewma_variance)), weight};
}

std::vector<double> log_returns(const std::vector<PriceBar>& prices,
                                std::size_t end_exclusive = 0) {
  const auto end = end_exclusive == 0 ? prices.size()
                                      : std::min(end_exclusive, prices.size());
  std::vector<double> result;
  if (end < 2) return result;
  result.reserve(end - 1);
  for (std::size_t i = 1; i < end; ++i) {
    const double previous = prices[i - 1].adjusted_close;
    const double current = prices[i].adjusted_close;
    if (previous > 0.0 && current > 0.0)
      result.push_back(std::log(current / previous));
  }
  return result;
}

double safe_ratio(double numerator, double denominator) {
  if (!std::isfinite(numerator) || !std::isfinite(denominator) ||
      std::abs(denominator) < 1e-12)
    return std::numeric_limits<double>::quiet_NaN();
  return numerator / denominator;
}

std::vector<double> bootstrap_monthly_returns(
    const std::vector<double>& returns, double daily_drift,
    const std::string& ticker) {
  std::vector<double> paths;
  if (returns.size() < 2) return paths;
  std::uint32_t seed = 2166136261u;
  for (const auto ch : ticker) seed = (seed ^ static_cast<unsigned char>(ch)) * 16777619u;
  seed ^= static_cast<std::uint32_t>(returns.size());
  std::mt19937 generator(seed);
  std::uniform_int_distribution<std::size_t> start_distribution(0, returns.size() - 1);
  const double historical_mean = mean(returns);
  paths.reserve(kBootstrapPaths);
  for (std::size_t path = 0; path < kBootstrapPaths; ++path) {
    double sum = 0.0;
    std::size_t sampled = 0;
    while (sampled < static_cast<std::size_t>(kForecastHorizon)) {
      const auto start = start_distribution(generator);
      for (std::size_t offset = 0;
           offset < kBootstrapBlock && sampled < static_cast<std::size_t>(kForecastHorizon);
           ++offset, ++sampled) {
        const auto index = (start + offset) % returns.size();
        sum += daily_drift + returns[index] - historical_mean;
      }
    }
    paths.push_back(sum);
  }
  return paths;
}

std::vector<double> simple_returns(const std::vector<PriceBar>& prices) {
  std::vector<double> result;
  if (prices.size() < 2) return result;
  result.reserve(prices.size() - 1);
  for (std::size_t i = 1; i < prices.size(); ++i)
    result.push_back(prices[i].adjusted_close / prices[i - 1].adjusted_close - 1.0);
  return result;
}

json finite_json(double value) {
  return std::isfinite(value) ? json(value) : json(nullptr);
}

json prices_json(const std::vector<PriceBar>& prices) {
  auto output = json::array();
  for (const auto& point : prices)
    output.push_back({{"date", point.date}, {"price", point.adjusted_close}});
  return output;
}

}  // namespace

StockMetrics calculate_stock_metrics(const StockHistory& stock,
                                     const std::vector<PriceBar>& benchmark,
                                     double annual_risk_free_rate) {
  StockMetrics result;
  result.ticker = stock.ticker;
  result.error = stock.error;
  result.observations = static_cast<int>(stock.prices.size());
  if (stock.prices.size() < 2) {
    result.status = "unavailable";
    if (result.error.empty()) result.error = "At least two closing prices are required.";
    return result;
  }
  result.status = "ready";
  const auto& prices = stock.prices;
  const double spot = prices.back().adjusted_close;
  result.current_price = spot;
  const auto logs = log_returns(prices);
  const auto simple = simple_returns(prices);
  const auto drift = estimate_drift(logs, annual_risk_free_rate);
  result.return_signal_weight = drift.signal_weight;
  result.expected_return = std::expm1(drift.daily * kTradingDays);
  const double sample_vol = std::sqrt(std::max(0.0, sample_variance(simple) * kTradingDays));
  result.historical_volatility = sample_vol;
  result.volatility = drift.daily_volatility * std::sqrt(kTradingDays);
  result.forecast_return = std::expm1(drift.daily * kForecastHorizon);
  result.forecast_price = spot * std::exp(std::clamp(drift.daily * kForecastHorizon, -20.0, 20.0));
  result.prediction = result.forecast_return > 0.005 ? "UP"
                      : result.forecast_return < -0.005 ? "DOWN" : "FLAT";

  auto bootstrap = bootstrap_monthly_returns(logs, drift.daily, stock.ticker);
  if (!bootstrap.empty()) {
    const auto low = quantile(bootstrap, 0.05);
    const auto high = quantile(bootstrap, 0.95);
    const auto expected_log = drift.daily * kForecastHorizon;
    result.forecast_lower_price = spot * std::exp(std::clamp(std::min(low, expected_log), -20.0, 20.0));
    result.forecast_upper_price = spot * std::exp(std::clamp(std::max(high, expected_log), -20.0, 20.0));
    result.probability_positive = static_cast<double>(std::count_if(
        bootstrap.begin(), bootstrap.end(), [](double value) { return value > 0.0; })) /
        static_cast<double>(bootstrap.size());
  }

  const double initial = prices.front().adjusted_close;
  result.expected_return = std::expm1(drift.daily * kTradingDays);
  result.max_drawdown = 0.0;
  double peak = initial;
  for (const auto& point : prices) {
    peak = std::max(peak, point.adjusted_close);
    result.max_drawdown = std::max(result.max_drawdown,
                                    1.0 - point.adjusted_close / peak);
  }
  result.downside_deviation = 0.0;
  const double daily_rf = std::expm1(std::log1p(std::max(-0.99, annual_risk_free_rate)) /
                                     kTradingDays);
  double downside_sum = 0.0;
  for (const auto value : simple) {
    const double downside = std::min(0.0, value - daily_rf);
    downside_sum += downside * downside;
  }
  result.downside_deviation = std::sqrt(downside_sum / simple.size() * kTradingDays);

  std::vector<double> one_month_returns;
  for (std::size_t i = static_cast<std::size_t>(kForecastHorizon); i < prices.size(); ++i)
    one_month_returns.push_back(prices[i].adjusted_close /
                                 prices[i - kForecastHorizon].adjusted_close - 1.0);
  if (!one_month_returns.empty()) {
    const double cutoff = quantile(one_month_returns, 0.05);
    double tail_sum = 0.0;
    std::size_t tail_count = 0;
    for (const auto value : one_month_returns) {
      if (value <= cutoff) { tail_sum += value; ++tail_count; }
    }
    const double worst = *std::min_element(one_month_returns.begin(), one_month_returns.end());
    result.var95_1m = std::max(0.0, -cutoff);
    result.cvar95_1m = std::max(0.0, tail_count ? -tail_sum / tail_count : -cutoff);
    result.worst_1m_loss = std::max(0.0, -worst);
  }

  const double excess_return = result.expected_return - annual_risk_free_rate;
  result.sharpe = safe_ratio(excess_return, result.volatility);
  result.sortino = safe_ratio(excess_return, result.downside_deviation);
  const double cagr_years = static_cast<double>(simple.size()) / kTradingDays;
  if (cagr_years > 0.0)
    result.cagr = std::expm1(std::log(spot / initial) / cagr_years);

  // CAPM uses only dates present in both series and returns computed before alignment.
  std::unordered_map<std::string, double> market_returns;
  for (std::size_t i = 1; i < benchmark.size(); ++i) {
    if (benchmark[i - 1].adjusted_close > 0.0)
      market_returns[benchmark[i].date] = benchmark[i].adjusted_close /
                                         benchmark[i - 1].adjusted_close - 1.0;
  }
  std::vector<double> paired_stock;
  std::vector<double> paired_market;
  for (std::size_t i = 1; i < prices.size(); ++i) {
    const auto market = market_returns.find(prices[i].date);
    if (market != market_returns.end()) {
      paired_stock.push_back(prices[i].adjusted_close / prices[i - 1].adjusted_close - 1.0);
      paired_market.push_back(market->second);
    }
  }
  if (paired_stock.size() > 2) {
    const auto mx = mean(paired_market), my = mean(paired_stock);
    double covariance = 0.0, market_variance = 0.0, stock_variance = 0.0;
    for (std::size_t i = 0; i < paired_stock.size(); ++i) {
      const double x = paired_market[i] - mx;
      const double y = paired_stock[i] - my;
      covariance += x * y;
      market_variance += x * x;
      stock_variance += y * y;
    }
    if (market_variance > 1e-16) {
      result.beta = covariance / market_variance;
      const double alpha_daily = (my - daily_rf) - result.beta * (mx - daily_rf);
      result.jensen_alpha = alpha_daily * kTradingDays;
      if (market_variance > 0.0 && stock_variance > 0.0)
        result.r_squared = std::clamp(covariance * covariance /
                                     (market_variance * stock_variance), 0.0, 1.0);
      result.treynor = safe_ratio(excess_return, result.beta);
    }
  }

  // Monthly, non-overlapping walk-forward evaluations use no prices after origin.
  if (prices.size() > kMinimumTrainingPrices + kForecastHorizon) {
    std::vector<double> return_errors;
    std::vector<double> price_errors;
    double bias = 0.0;
    for (std::size_t origin = kMinimumTrainingPrices - 1;
         origin + kForecastHorizon < prices.size();
         origin += kForecastHorizon) {
      std::vector<double> training;
      training.reserve(origin);
      for (std::size_t i = 1; i <= origin; ++i)
        training.push_back(std::log(prices[i].adjusted_close /
                                    prices[i - 1].adjusted_close));
      const auto estimate = estimate_drift(training, annual_risk_free_rate);
      if (!std::isfinite(estimate.daily)) continue;
      const auto& start = prices[origin];
      const auto& actual = prices[origin + kForecastHorizon];
      const double predicted = start.adjusted_close * std::exp(std::clamp(
          estimate.daily * kForecastHorizon, -20.0, 20.0));
      const double predicted_return = predicted / start.adjusted_close - 1.0;
      const double actual_return = actual.adjusted_close / start.adjusted_close - 1.0;
      const double error = actual_return - predicted_return;
      result.validation.push_back({start.date, actual.date, predicted,
          actual.adjusted_close, actual.adjusted_close - predicted,
          predicted > 0.0 ? (actual.adjusted_close - predicted) / predicted : 0.0,
          predicted_return, actual_return});
      return_errors.push_back(std::abs(error));
      price_errors.push_back(std::abs(actual.adjusted_close - predicted));
      bias += error;
    }
    result.validation_count = static_cast<int>(result.validation.size());
    if (!return_errors.empty()) {
      result.validation_mae_return = mean(return_errors);
      result.validation_mae_price = mean(price_errors);
      result.validation_bias_return = bias / static_cast<double>(return_errors.size());
    }
  }

  const auto recent_start = prices.size() > 126 ? prices.size() - 126 : 0;
  result.recent_prices.assign(prices.begin() + static_cast<std::ptrdiff_t>(recent_start),
                              prices.end());
  if (prices.size() < kMinimumTrainingPrices)
    result.history_quality = "short history";
  else if (result.validation_count == 0)
    result.history_quality = "not validated";
  else if (result.validation_count < 12)
    result.history_quality = "limited validation";
  else
    result.history_quality = "walk-forward validated";
  return result;
}

ScreenResult analyze_market(const MarketSnapshot& snapshot,
                            double annual_risk_free_rate) {
  ScreenResult result;
  result.benchmark = snapshot.benchmark;
  result.period = snapshot.period;
  result.universe = snapshot.universe;
  result.universe_label = snapshot.universe_label;
  result.universe_count = snapshot.universe_count;
  result.page = snapshot.page;
  result.page_size = snapshot.page_size;
  result.total_pages = snapshot.total_pages;
  result.annual_risk_free_rate = annual_risk_free_rate;
  result.universe_warning = snapshot.universe_warning;
  result.stocks.reserve(snapshot.stocks.size());
  for (const auto& stock : snapshot.stocks)
    result.stocks.push_back(calculate_stock_metrics(stock, snapshot.benchmark_prices,
                                                     annual_risk_free_rate));
  return result;
}

json stock_to_json(const StockMetrics& stock) {
  auto validation = json::array();
  for (const auto& point : stock.validation) {
    validation.push_back({
        {"origin_date", point.origin_date}, {"target_date", point.target_date},
        {"predicted_price", point.predicted_price}, {"actual_price", point.actual_price},
        {"deviation", point.deviation}, {"deviation_percent", point.deviation_percent},
        {"predicted_return", point.predicted_return}, {"actual_return", point.actual_return},
    });
  }
  return {
      {"ticker", stock.ticker}, {"status", stock.status}, {"error", stock.error},
      {"observations", stock.observations}, {"history_quality", stock.history_quality},
      {"current_price", finite_json(stock.current_price)},
      {"cagr", finite_json(stock.cagr)},
      {"prediction", stock.prediction}, {"forecast_price", finite_json(stock.forecast_price)},
      {"forecast_return", finite_json(stock.forecast_return)},
      {"forecast_lower_price", finite_json(stock.forecast_lower_price)},
      {"forecast_upper_price", finite_json(stock.forecast_upper_price)},
      {"probability_positive", finite_json(stock.probability_positive)},
      {"expected_return", finite_json(stock.expected_return)},
      {"return_signal_weight", finite_json(stock.return_signal_weight)},
      {"volatility", finite_json(stock.volatility)},
      {"historical_volatility", finite_json(stock.historical_volatility)},
      {"beta", finite_json(stock.beta)},
      {"downside_deviation", finite_json(stock.downside_deviation)},
      {"max_drawdown", finite_json(stock.max_drawdown)},
      {"var95_1m", finite_json(stock.var95_1m)},
      {"cvar95_1m", finite_json(stock.cvar95_1m)},
      {"worst_1m_loss", finite_json(stock.worst_1m_loss)},
      {"sharpe", finite_json(stock.sharpe)}, {"sortino", finite_json(stock.sortino)},
      {"treynor", finite_json(stock.treynor)},
      {"jensen_alpha", finite_json(stock.jensen_alpha)},
      {"r_squared", finite_json(stock.r_squared)},
      {"validation_mae_return", finite_json(stock.validation_mae_return)},
      {"validation_mae_price", finite_json(stock.validation_mae_price)},
      {"validation_bias_return", finite_json(stock.validation_bias_return)},
      {"validation_count", stock.validation_count},
      {"prices", prices_json(stock.recent_prices)}, {"validation", validation},
  };
}

json screen_to_json(const ScreenResult& result) {
  auto stocks = json::array();
  for (const auto& stock : result.stocks) stocks.push_back(stock_to_json(stock));
  return {
      {"market", result.market}, {"benchmark", result.benchmark},
      {"period", result.period}, {"annual_risk_free_rate", result.annual_risk_free_rate},
      {"universe", result.universe}, {"universe_label", result.universe_label},
      {"universe_count", result.universe_count}, {"page", result.page},
      {"page_size", result.page_size}, {"total_pages", result.total_pages},
      {"count", result.universe_count}, {"stocks", stocks},
      {"universe_warning", result.universe_warning},
  };
}

json history_to_json(const StockHistory& stock,
                     const MarketSnapshot& snapshot) {
  return {{"ticker", stock.ticker}, {"period", snapshot.period},
          {"prices", prices_json(stock.prices)},
          {"benchmark", prices_json(snapshot.benchmark_prices)},
          {"error", stock.error}};
}

}  // namespace finpro
