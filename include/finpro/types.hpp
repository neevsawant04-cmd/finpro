#pragma once

#include <limits>
#include <cstddef>
#include <string>
#include <vector>

namespace finpro {

inline constexpr int kTradingDays = 252;
inline constexpr int kForecastHorizon = 21;

struct PriceBar {
  long long timestamp{};
  std::string date;
  double adjusted_close{};
};

struct StockHistory {
  std::string ticker;
  std::vector<PriceBar> prices;
  std::string error;
};

struct MarketSnapshot {
  std::string period;
  std::string benchmark{"^NSEI"};
  std::string universe{"nifty50"};
  std::string universe_label{"NIFTY 50"};
  std::size_t universe_count{50};
  std::size_t page{1};
  std::size_t page_size{50};
  std::size_t total_pages{1};
  std::vector<PriceBar> benchmark_prices;
  std::vector<StockHistory> stocks;
  std::string universe_warning;
};

struct ValidationPoint {
  std::string origin_date;
  std::string target_date;
  double predicted_price{};
  double actual_price{};
  double deviation{};
  double deviation_percent{};
  double predicted_return{};
  double actual_return{};
};

struct StockMetrics {
  std::string ticker;
  std::string status{"unavailable"};
  std::string error;
  int observations{};
  std::string history_quality{"unavailable"};
  double current_price{std::numeric_limits<double>::quiet_NaN()};
  double cagr{std::numeric_limits<double>::quiet_NaN()};
  double expected_return{std::numeric_limits<double>::quiet_NaN()};
  double return_signal_weight{std::numeric_limits<double>::quiet_NaN()};
  double volatility{std::numeric_limits<double>::quiet_NaN()};
  double historical_volatility{std::numeric_limits<double>::quiet_NaN()};
  double beta{std::numeric_limits<double>::quiet_NaN()};
  double downside_deviation{std::numeric_limits<double>::quiet_NaN()};
  double max_drawdown{std::numeric_limits<double>::quiet_NaN()};
  double var95_1m{std::numeric_limits<double>::quiet_NaN()};
  double cvar95_1m{std::numeric_limits<double>::quiet_NaN()};
  double worst_1m_loss{std::numeric_limits<double>::quiet_NaN()};
  double sharpe{std::numeric_limits<double>::quiet_NaN()};
  double sortino{std::numeric_limits<double>::quiet_NaN()};
  double treynor{std::numeric_limits<double>::quiet_NaN()};
  double jensen_alpha{std::numeric_limits<double>::quiet_NaN()};
  double r_squared{std::numeric_limits<double>::quiet_NaN()};
  double forecast_price{std::numeric_limits<double>::quiet_NaN()};
  double forecast_return{std::numeric_limits<double>::quiet_NaN()};
  double forecast_lower_price{std::numeric_limits<double>::quiet_NaN()};
  double forecast_upper_price{std::numeric_limits<double>::quiet_NaN()};
  double probability_positive{std::numeric_limits<double>::quiet_NaN()};
  double validation_mae_return{std::numeric_limits<double>::quiet_NaN()};
  double validation_mae_price{std::numeric_limits<double>::quiet_NaN()};
  double validation_bias_return{std::numeric_limits<double>::quiet_NaN()};
  int validation_count{};
  std::string prediction{"N/A"};
  std::vector<PriceBar> recent_prices;
  std::vector<ValidationPoint> validation;
};

struct ScreenResult {
  std::string market{"Indian Market (NSE)"};
  std::string benchmark{"^NSEI"};
  std::string period{"5y"};
  std::string universe{"nifty50"};
  std::string universe_label{"NIFTY 50"};
  std::size_t universe_count{50};
  std::size_t page{1};
  std::size_t page_size{50};
  std::size_t total_pages{1};
  double annual_risk_free_rate{0.072};
  std::vector<StockMetrics> stocks;
  std::string universe_warning;
};

}  // namespace finpro
