#include "finpro/server.hpp"

#include "finpro/forecast.hpp"
#include "finpro/types.hpp"

#include <httplib.h>
#include <nlohmann/json.hpp>

#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <limits>
#include <numeric>
#include <string>
#include <unordered_map>
#include <utility>
#include <vector>

namespace finpro {
namespace {

using json = nlohmann::json;

void send_json(httplib::Response& response, const json& payload,
               int status = 200) {
  response.status = status;
  response.set_content(payload.dump(), "application/json; charset=utf-8");
  response.set_header("Cache-Control", "no-store");
}

bool valid_period(const std::string& value) {
  return value == "1y" || value == "3y" || value == "5y";
}

bool valid_universe(const std::string& value) {
  return value == "nifty50" || value == "nifty500" || value == "nse_all" || value == "nse_other";
}

std::string query_value(const httplib::Request& request, const std::string& key,
                        const std::string& fallback) {
  return request.has_param(key) ? request.get_param_value(key) : fallback;
}

double query_number(const httplib::Request& request, const std::string& key,
                    double fallback, double lower, double upper) {
  if (!request.has_param(key)) return fallback;
  const auto raw = request.get_param_value(key);
  char* end = nullptr;
  const auto value = std::strtod(raw.c_str(), &end);
  if (end == raw.c_str() || *end != '\0' || !std::isfinite(value)) return fallback;
  return std::clamp(value, lower, upper);
}

std::size_t query_integer(const httplib::Request& request, const std::string& key,
                          std::size_t fallback, std::size_t lower,
                          std::size_t upper) {
  if (!request.has_param(key)) return fallback;
  const auto raw = request.get_param_value(key);
  char* end = nullptr;
  const auto value = std::strtoull(raw.c_str(), &end, 10);
  if (end == raw.c_str() || *end != '\0') return fallback;
  return std::clamp<std::size_t>(static_cast<std::size_t>(value), lower, upper);
}

bool read_universe_page(const httplib::Request& request, std::string& universe,
                        std::size_t& page, std::size_t& page_size,
                        httplib::Response& response) {
  universe = query_value(request, "universe", "nifty500");
  if (!valid_universe(universe)) {
    send_json(response, {{"error", "universe must be nifty50, nifty500, nse_all, or nse_other"}}, 400);
    return false;
  }
  const auto default_page_size = universe == "nifty50" ? std::size_t{50}
                                                        : std::size_t{25};
  page = query_integer(request, "page", 1, 1, 1000);
  page_size = query_integer(request, "page_size", default_page_size, 1, 50);
  return true;
}

const StockHistory* find_history(const MarketSnapshot& snapshot,
                                 const std::string& ticker) {
  const auto found = std::find_if(snapshot.stocks.begin(), snapshot.stocks.end(),
      [&](const StockHistory& stock) { return stock.ticker == ticker; });
  return found == snapshot.stocks.end() ? nullptr : &*found;
}

double sample_var_sim(const std::vector<double>& values);

json simulation_json(const StockHistory& stock, const MarketSnapshot& snapshot,
                     double annual_risk_free_rate, double target_volatility,
                     double transaction_cost_bps) {
  constexpr std::size_t lookback = 63;
  const double daily_rf = std::expm1(std::log1p(annual_risk_free_rate) / kTradingDays);
  const double cost = transaction_cost_bps / 10000.0;
  std::unordered_map<std::string, double> market_daily;
  for (std::size_t i = 1; i < snapshot.benchmark_prices.size(); ++i) {
    const auto& prev = snapshot.benchmark_prices[i - 1];
    const auto& current = snapshot.benchmark_prices[i];
    market_daily[current.date] = current.adjusted_close / prev.adjusted_close - 1.0;
  }

  std::vector<double> returns;
  std::vector<std::string> dates;
  std::vector<double> benchmark_returns;
  for (std::size_t i = 1; i < stock.prices.size(); ++i) {
    const auto market = market_daily.find(stock.prices[i].date);
    if (market == market_daily.end()) continue;
    dates.push_back(stock.prices[i].date);
    returns.push_back(stock.prices[i].adjusted_close / stock.prices[i - 1].adjusted_close - 1.0);
    benchmark_returns.push_back(market->second);
  }
  if (returns.size() <= lookback + 1)
    return {{"error", "Not enough aligned history for the simulation warm-up."}};

  std::vector<double> strategy_wealth{1.0}, stock_wealth{1.0}, market_wealth{1.0};
  std::vector<double> exposures;
  json wealth_points = json::array();
  json exposure_points = json::array();
  double previous_exposure = 0.0;
  double total_turnover = 0.0;
  const double target = std::clamp(target_volatility, 0.01, 1.0);
  for (std::size_t i = lookback; i < returns.size(); ++i) {
    const auto first = returns.begin() + static_cast<std::ptrdiff_t>(i - lookback);
    const auto last = returns.begin() + static_cast<std::ptrdiff_t>(i);
    const std::vector<double> trailing(first, last);
    const double annual_vol = std::sqrt(std::max(0.0, sample_var_sim(trailing) * kTradingDays));
    const double exposure = annual_vol > 1e-9 ? std::clamp(target / annual_vol, 0.0, 1.0) : 1.0;
    const double turnover = std::abs(exposure - previous_exposure);
    const double strategy_return = exposure * returns[i] + (1.0 - exposure) * daily_rf - turnover * cost;
    strategy_wealth.push_back(strategy_wealth.back() * (1.0 + strategy_return));
    stock_wealth.push_back(stock_wealth.back() * (1.0 + returns[i] - (i == lookback ? cost : 0.0)));
    market_wealth.push_back(market_wealth.back() * (1.0 + benchmark_returns[i] - (i == lookback ? cost : 0.0)));
    exposures.push_back(exposure);
    total_turnover += turnover;
    previous_exposure = exposure;
    wealth_points.push_back({{"date", dates[i]}, {"risk_control", strategy_wealth.back()},
                             {"buy_hold_stock", stock_wealth.back()},
                             {"buy_hold_nifty", market_wealth.back()}});
    exposure_points.push_back({{"date", dates[i]}, {"exposure", exposure}});
  }
  strategy_wealth.back() *= (1.0 - previous_exposure * cost);
  total_turnover += previous_exposure;
  const double cost_drag = total_turnover * cost;
  const double days = static_cast<double>(strategy_wealth.size());
  const double cagr = days > 0.0 ? std::pow(strategy_wealth.back(), kTradingDays / days) - 1.0 : 0.0;
  double peak = strategy_wealth.front(), max_drawdown = 0.0;
  for (const auto value : strategy_wealth) {
    peak = std::max(peak, value);
    max_drawdown = std::max(max_drawdown, 1.0 - value / peak);
  }
  return {
      {"ticker", stock.ticker},
      {"summary", {{"strategy_total_return", strategy_wealth.back() - 1.0},
                    {"strategy_cagr", cagr}, {"strategy_max_drawdown", max_drawdown},
                    {"stock_buy_hold_return", stock_wealth.back() - 1.0},
                    {"nifty_buy_hold_return", market_wealth.back() - 1.0},
                    {"estimated_turnover", total_turnover},
                    {"estimated_cost_drag", cost_drag},
                    {"target_volatility", target}}},
      {"wealth", wealth_points}, {"exposure", exposure_points},
  };
}

double sample_var_sim(const std::vector<double>& values) {
  if (values.size() < 2) return 0.0;
  const double center = std::accumulate(values.begin(), values.end(), 0.0) / values.size();
  double sum = 0.0;
  for (const auto value : values) sum += (value - center) * (value - center);
  return sum / static_cast<double>(values.size() - 1);
}

}  // namespace

void run_server(MarketDataService& market_data, const std::string& host,
                int port, const std::string& web_root) {
  httplib::Server server;
  server.new_task_queue = [] { return new httplib::ThreadPool(12); };
  server.set_payload_max_length(1024 * 1024);
  server.set_mount_point("/", web_root);

  server.Get("/api/health", [](const httplib::Request&, httplib::Response& response) {
    send_json(response, {{"status", "ok"}, {"runtime", "C++20"}});
  });

  server.Get("/api/markets", [](const httplib::Request&, httplib::Response& response) {
    send_json(response, json::array({
        {{"market", "Indian Market (NSE)"}, {"universe", "nifty50"},
         {"benchmark", "^NSEI"}, {"currency", "INR"}, {"constituent_count", 50}},
        {{"market", "Indian Market (NSE)"}, {"universe", "nifty500"},
         {"benchmark", "^CRSLDX"}, {"currency", "INR"}, {"constituent_count", 500}},
        {{"market", "Indian Market (NSE)"}, {"universe", "nse_all"},
         {"benchmark", "^CRSLDX"}, {"currency", "INR"},
         {"constituent_count", nullptr}, {"dynamic_constituent_count", true}},
        {{"market", "Indian Market (NSE)"}, {"universe", "nse_other"},
         {"benchmark", "^CRSLDX"}, {"currency", "INR"},
         {"constituent_count", nullptr}, {"dynamic_constituent_count", true}}
    }));
  });

  server.Get("/api/screen", [&market_data](const httplib::Request& request,
                                           httplib::Response& response) {
    const auto period = query_value(request, "period", "5y");
    if (!valid_period(period)) {
      send_json(response, {{"error", "period must be 1y, 3y, or 5y"}}, 400);
      return;
    }
    std::string universe;
    std::size_t page = 1, page_size = 25;
    if (!read_universe_page(request, universe, page, page_size, response)) return;
    const double rf = query_number(request, "risk_free_rate", 0.072, -0.10, 0.30);
    send_json(response, screen_to_json(
        analyze_market(market_data.load(period, universe, page, page_size), rf)));
  });

  server.Get(R"(/api/metrics/(.+))", [&market_data](const httplib::Request& request,
                                                   httplib::Response& response) {
    const auto ticker = request.matches[1].str();
    const auto period = query_value(request, "period", "5y");
    if (!valid_period(period)) {
      send_json(response, {{"error", "period must be 1y, 3y, or 5y"}}, 400);
      return;
    }
    std::string universe;
    std::size_t page = 1, page_size = 25;
    if (!read_universe_page(request, universe, page, page_size, response)) return;
    const auto snapshot = market_data.load(period, universe, page, page_size);
    const auto* stock = find_history(snapshot, ticker);
    if (!stock) { send_json(response, {{"error", "Ticker is not in the selected universe page."}}, 404); return; }
    const double rf = query_number(request, "risk_free_rate", 0.072, -0.10, 0.30);
    send_json(response, stock_to_json(calculate_stock_metrics(*stock, snapshot.benchmark_prices, rf)));
  });

  server.Get(R"(/api/history/(.+))", [&market_data](const httplib::Request& request,
                                                   httplib::Response& response) {
    const auto ticker = request.matches[1].str();
    const auto period = query_value(request, "period", "5y");
    if (!valid_period(period)) {
      send_json(response, {{"error", "period must be 1y, 3y, or 5y"}}, 400);
      return;
    }
    std::string universe;
    std::size_t page = 1, page_size = 25;
    if (!read_universe_page(request, universe, page, page_size, response)) return;
    const auto snapshot = market_data.load(period, universe, page, page_size);
    const auto* stock = find_history(snapshot, ticker);
    if (!stock) { send_json(response, {{"error", "Ticker is not in the selected universe page."}}, 404); return; }
    send_json(response, history_to_json(*stock, snapshot));
  });

  server.Get(R"(/api/simulation/(.+))", [&market_data](const httplib::Request& request,
                                                       httplib::Response& response) {
    const auto ticker = request.matches[1].str();
    const auto period = query_value(request, "period", "5y");
    if (!valid_period(period)) {
      send_json(response, {{"error", "period must be 1y, 3y, or 5y"}}, 400);
      return;
    }
    std::string universe;
    std::size_t page = 1, page_size = 25;
    if (!read_universe_page(request, universe, page, page_size, response)) return;
    const auto snapshot = market_data.load(period, universe, page, page_size);
    const auto* stock = find_history(snapshot, ticker);
    if (!stock) { send_json(response, {{"error", "Ticker is not in the selected universe page."}}, 404); return; }
    const double rf = query_number(request, "risk_free_rate", 0.072, -0.10, 0.30);
    const double target = query_number(request, "target_volatility", 0.15, 0.05, 0.40);
    const double costs = query_number(request, "cost_bps", 10.0, 0.0, 1000.0);
    const auto result = simulation_json(*stock, snapshot, rf, target, costs);
    if (result.contains("error")) { send_json(response, result, 422); return; }
    send_json(response, result);
  });

  std::cout << "Dashboard: http://" << host << ':' << port << '\n';
  if (!server.listen(host, port)) {
    std::cerr << "Could not bind the HTTP server to " << host << ':' << port << '\n';
  }
}

}  // namespace finpro
