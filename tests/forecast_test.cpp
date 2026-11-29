#include "finpro/forecast.hpp"

#include <cmath>
#include <cstdlib>
#include <iostream>
#include <string>
#include <vector>

int main() {
  finpro::StockHistory stock;
  stock.ticker = "TEST.NS";
  std::vector<finpro::PriceBar> benchmark;
  double stock_price = 100.0;
  double market_price = 22000.0;
  for (int i = 0; i < 800; ++i) {
    const auto date = "session-" + std::to_string(i);
    if (i > 0) {
      stock_price *= std::exp(0.00045 + 0.014 * std::sin(i * 0.17) +
                              0.005 * std::cos(i * 0.037));
      market_price *= std::exp(0.00030 + 0.009 * std::sin(i * 0.13) +
                               0.003 * std::cos(i * 0.041));
    }
    stock.prices.push_back({i * 86400LL, date, stock_price});
    benchmark.push_back({i * 86400LL, date, market_price});
  }

  const auto result = finpro::calculate_stock_metrics(stock, benchmark, 0.072);
  if (result.status != "ready" || !(result.forecast_price > 0.0) ||
      !(result.forecast_lower_price <= result.forecast_price) ||
      !(result.forecast_price <= result.forecast_upper_price) ||
      result.validation_count < 10 || !std::isfinite(result.validation_mae_return)) {
    std::cerr << "Forecast smoke test failed.\n";
    return EXIT_FAILURE;
  }
  std::cout << "Forecast smoke test passed with " << result.validation_count
            << " out-of-sample monthly windows.\n";
  return EXIT_SUCCESS;
}

