#pragma once

#include "finpro/data_loader.hpp"

#include <string>

namespace finpro {

void run_server(MarketDataService& market_data, const std::string& host,
                int port, const std::string& web_root);

}  // namespace finpro

