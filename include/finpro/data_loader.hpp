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
  MarketSnapshot load(const std::string& period);

 private:
  struct CacheEntry {
    std::chrono::steady_clock::time_point created;
    std::shared_ptr<MarketSnapshot> snapshot;
  };

  std::shared_ptr<MarketSnapshot> download_snapshot(const std::string& period);
  std::mutex cache_mutex_;
  std::unordered_map<std::string, CacheEntry> cache_;
};

}  // namespace finpro

