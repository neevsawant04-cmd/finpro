#pragma once

#include "finpro/types.hpp"

#include <nlohmann/json.hpp>

namespace finpro {

StockMetrics calculate_stock_metrics(const StockHistory& stock,
                                     const std::vector<PriceBar>& benchmark,
                                     double annual_risk_free_rate);
ScreenResult analyze_market(const MarketSnapshot& snapshot,
                            double annual_risk_free_rate);
nlohmann::json stock_to_json(const StockMetrics& stock);
nlohmann::json screen_to_json(const ScreenResult& result);
nlohmann::json history_to_json(const StockHistory& stock,
                               const MarketSnapshot& snapshot);

}  // namespace finpro

