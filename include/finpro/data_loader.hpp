#pragma once

#include "finpro/types.hpp"

#include <chrono>
#include <memory>
#include <mutex>
#include <string>
#include <unordered_map>

namespace finpro {

class MarketDataService {
 public:
  MarketSnapshot load(const std::string& period,
                      const std::string& universe = "nifty50",
                      std::size_t page = 1,
                      std::size_t page_size = 50);

 private:
  struct CacheEntry {
    std::chrono::steady_clock::time_point created;
    std::shared_ptr<MarketSnapshot> snapshot;
  };

  std::shared_ptr<MarketSnapshot> download_snapshot(const std::string& period,
                                                    const std::string& universe,
                                                    std::size_t page,
                                                    std::size_t page_size);
  std::mutex cache_mutex_;
  std::unordered_map<std::string, CacheEntry> cache_;
};

}  // namespace finpro
