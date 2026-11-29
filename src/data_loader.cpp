#include "finpro/data_loader.hpp"

#include <curl/curl.h>
#include <nlohmann/json.hpp>

#include <algorithm>
#include <array>
#include <atomic>
#include <cctype>
#include <chrono>
#include <cmath>
#include <future>
#include <limits>
#include <mutex>
#include <sstream>
#include <thread>
#include <utility>
#include <vector>

namespace finpro {
namespace {

using json = nlohmann::json;

constexpr const char* kNifty50Csv =
    "https://www.niftyindices.com/IndexConstituent/ind_nifty50list.csv";
constexpr const char* kNifty500Csv =
    "https://www.niftyindices.com/IndexConstituent/ind_nifty500list.csv";
constexpr const char* kAllEquityCsv =
    "https://nsearchives.nseindia.com/content/equities/EQUITY_L.csv";
constexpr const char* kSmeEquityCsv =
    "https://nsearchives.nseindia.com/emerge/corporates/content/SME_EQUITY_L.csv";
constexpr const char* kUserAgent =
    "Mozilla/5.0 (compatible; FinProNSE/1.0; market-data-client)";

void initialize_curl() {
  static std::once_flag curl_initialized;
  std::call_once(curl_initialized, [] { curl_global_init(CURL_GLOBAL_DEFAULT); });
}

const std::vector<std::string>& fallback_tickers() {
  static const std::vector<std::string> values{
      "ADANIENT.NS", "ADANIPORTS.NS", "APOLLOHOSP.NS", "ASIANPAINT.NS",
      "AXISBANK.NS", "BAJAJ-AUTO.NS", "BAJAJFINSV.NS", "BAJFINANCE.NS",
      "BEL.NS", "BHARTIARTL.NS", "BSE.NS", "CIPLA.NS", "COALINDIA.NS",
      "DRREDDY.NS", "EICHERMOT.NS", "ETERNAL.NS", "GRASIM.NS",
      "HCLTECH.NS", "HDFCBANK.NS", "HDFCLIFE.NS", "HINDALCO.NS",
      "HINDUNILVR.NS", "ICICIBANK.NS", "INDIGO.NS", "INFY.NS", "ITC.NS",
      "JIOFIN.NS", "JSWSTEEL.NS", "KOTAKBANK.NS", "LT.NS", "M&M.NS",
      "MARUTI.NS", "MAXHEALTH.NS", "NESTLEIND.NS", "NTPC.NS", "ONGC.NS",
      "POWERGRID.NS", "RELIANCE.NS", "SBILIFE.NS", "SBIN.NS",
      "SHRIRAMFIN.NS", "SUNPHARMA.NS", "TATACONSUM.NS", "TATASTEEL.NS",
      "TCS.NS", "TECHM.NS", "TITAN.NS", "TMPV.NS", "TRENT.NS",
      "ULTRACEMCO.NS"};
  return values;
}

std::size_t write_callback(char* data, std::size_t size, std::size_t count,
                           void* destination) {
  const auto bytes = size * count;
  static_cast<std::string*>(destination)->append(data, bytes);
  return bytes;
}

std::string get_url(const std::string& url, const std::string& referer = {}) {
  initialize_curl();
  CURL* handle = curl_easy_init();
  if (!handle) return {};
  std::string body;
  curl_easy_setopt(handle, CURLOPT_URL, url.c_str());
  curl_easy_setopt(handle, CURLOPT_USERAGENT, kUserAgent);
  curl_easy_setopt(handle, CURLOPT_FOLLOWLOCATION, 1L);
  curl_easy_setopt(handle, CURLOPT_MAXREDIRS, 5L);
  curl_easy_setopt(handle, CURLOPT_CONNECTTIMEOUT, 8L);
  curl_easy_setopt(handle, CURLOPT_TIMEOUT, 25L);
  curl_easy_setopt(handle, CURLOPT_NOSIGNAL, 1L);
  curl_easy_setopt(handle, CURLOPT_ACCEPT_ENCODING, "");
  curl_easy_setopt(handle, CURLOPT_WRITEFUNCTION, write_callback);
  curl_easy_setopt(handle, CURLOPT_WRITEDATA, &body);
  if (!referer.empty()) curl_easy_setopt(handle, CURLOPT_REFERER, referer.c_str());
  const auto status = curl_easy_perform(handle);
  long response_code = 0;
  curl_easy_getinfo(handle, CURLINFO_RESPONSE_CODE, &response_code);
  curl_easy_cleanup(handle);
  if (status != CURLE_OK || response_code < 200 || response_code >= 300) return {};
  return body;
}

std::string url_encode(CURL* handle, const std::string& value) {
  char* encoded = curl_easy_escape(handle, value.c_str(),
                                   static_cast<int>(value.size()));
  if (!encoded) return value;
  std::string result(encoded);
  curl_free(encoded);
  return result;
}

std::string trim(std::string value) {
  const auto not_space = [](unsigned char c) { return !std::isspace(c); };
  value.erase(value.begin(), std::find_if(value.begin(), value.end(), not_space));
  value.erase(std::find_if(value.rbegin(), value.rend(), not_space).base(),
              value.end());
  return value;
}

std::vector<std::string> csv_fields(const std::string& line) {
  std::vector<std::string> fields;
  std::string current;
  bool quoted = false;
  for (std::size_t i = 0; i < line.size(); ++i) {
    const char ch = line[i];
    if (ch == '"') {
      if (quoted && i + 1 < line.size() && line[i + 1] == '"') {
        current.push_back('"');
        ++i;
      } else {
        quoted = !quoted;
      }
    } else if (ch == ',' && !quoted) {
      fields.push_back(trim(current));
      current.clear();
    } else {
      current.push_back(ch);
    }
  }
  fields.push_back(trim(current));
  return fields;
}

std::vector<std::string> parse_constituents(const std::string& csv,
                                            std::size_t minimum,
                                            std::size_t maximum) {
  std::istringstream input(csv);
  std::string line;
  if (!std::getline(input, line)) return {};
  auto headers = csv_fields(line);
  auto symbol_column = std::find_if(headers.begin(), headers.end(), [](const auto& h) {
    std::string lower = h;
    std::transform(lower.begin(), lower.end(), lower.begin(),
                   [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    return lower == "symbol";
  });
  if (symbol_column == headers.end()) return {};
  const auto column = static_cast<std::size_t>(std::distance(headers.begin(), symbol_column));
  std::vector<std::string> result;
  while (std::getline(input, line)) {
    const auto fields = csv_fields(line);
    if (column >= fields.size()) continue;
    auto symbol = fields[column];
    std::transform(symbol.begin(), symbol.end(), symbol.begin(),
                   [](unsigned char c) { return static_cast<char>(std::toupper(c)); });
    if (symbol.empty() || symbol.find_first_not_of("A-Z0-9&-_") != std::string::npos)
      continue;
    const auto ticker = symbol + ".NS";
    if (std::find(result.begin(), result.end(), ticker) == result.end())
      result.push_back(ticker);
  }
  return result.size() >= minimum && result.size() <= maximum
      ? result : std::vector<std::string>{};
}

std::vector<std::string> load_constituents(const std::string& universe,
                                           std::string& warning) {
  if (universe == "nifty50") {
    auto tickers = parse_constituents(
        get_url(kNifty50Csv, "https://www.niftyindices.com/"), 50, 50);
    if (tickers.empty()) {
      warning = "The official NIFTY 50 constituent list could not be retrieved; using the built-in 50-symbol list.";
      return fallback_tickers();
    }
    return tickers;
  }
  if (universe == "nifty500") {
    return parse_constituents(
        get_url(kNifty500Csv, "https://www.niftyindices.com/"), 450, 550);
  }

  auto tickers = parse_constituents(
      get_url(kAllEquityCsv, "https://www.nseindia.com/"), 1000, 5000);
  if (tickers.empty()) return {};
  const auto sme_tickers = parse_constituents(
      get_url(kSmeEquityCsv, "https://www.nseindia.com/"), 0, 5000);
  for (const auto& ticker : sme_tickers) {
    if (std::find(tickers.begin(), tickers.end(), ticker) == tickers.end())
      tickers.push_back(ticker);
  }
  if (sme_tickers.empty()) {
    warning = "The NSE main-board list loaded, but its separate SME symbol list was unavailable.";
  }
  if (universe != "nse_other") return tickers;

  const auto nifty500_tickers = parse_constituents(
      get_url(kNifty500Csv, "https://www.niftyindices.com/"), 450, 550);
  if (nifty500_tickers.empty()) {
    warning = "The NIFTY 500 member list could not be loaded, so outside-index stocks cannot be separated safely.";
    return {};
  }
  tickers.erase(std::remove_if(tickers.begin(), tickers.end(),
      [&](const std::string& ticker) {
        return std::find(nifty500_tickers.begin(), nifty500_tickers.end(), ticker) !=
               nifty500_tickers.end();
      }), tickers.end());
  return tickers;
}

std::string date_from_timestamp(long long timestamp) {
  using namespace std::chrono;
  const year_month_day date{floor<days>(sys_seconds{seconds{timestamp}})};
  std::ostringstream output;
  output << static_cast<int>(date.year()) << '-';
  if (static_cast<unsigned>(date.month()) < 10) output << '0';
  output << static_cast<unsigned>(date.month()) << '-';
  if (static_cast<unsigned>(date.day()) < 10) output << '0';
  output << static_cast<unsigned>(date.day());
  return output.str();
}

StockHistory download_history(const std::string& ticker,
                              const std::string& period) {
  StockHistory history;
  history.ticker = ticker;
  initialize_curl();
  CURL* escape_handle = curl_easy_init();
  if (!escape_handle) {
    history.error = "Could not initialize the market data client.";
    return history;
  }
  const auto encoded_ticker = url_encode(escape_handle, ticker);
  curl_easy_cleanup(escape_handle);
  const auto url = "https://query1.finance.yahoo.com/v8/finance/chart/" +
                   encoded_ticker + "?range=" + period +
                   "&interval=1d&events=div%2Csplits";
  const auto response = get_url(url);
  if (response.empty()) {
    history.error = "Market data provider returned no response.";
    return history;
  }

  const auto document = json::parse(response, nullptr, false);
  if (document.is_discarded() || !document.contains("chart") ||
      !document["chart"].contains("result") ||
      document["chart"]["result"].is_null() ||
      document["chart"]["result"].empty()) {
    history.error = "No historical prices returned for this symbol.";
    return history;
  }
  const auto& result = document["chart"]["result"][0];
  if (!result.contains("timestamp") || !result["timestamp"].is_array() ||
      !result.contains("indicators")) {
    history.error = "The market data response did not contain price history.";
    return history;
  }
  const auto& timestamps = result["timestamp"];
  const auto& indicators = result["indicators"];
  if (!indicators.contains("quote") || indicators["quote"].empty() ||
      !indicators["quote"][0].contains("close")) {
    history.error = "The market data response did not contain close prices.";
    return history;
  }
  const auto& closes = indicators["quote"][0]["close"];
  const json* adjusted = nullptr;
  if (indicators.contains("adjclose") && !indicators["adjclose"].empty() &&
      indicators["adjclose"][0].contains("adjclose")) {
    adjusted = &indicators["adjclose"][0]["adjclose"];
  }
  for (std::size_t i = 0; i < timestamps.size() && i < closes.size(); ++i) {
    if (!timestamps[i].is_number_integer()) continue;
    double value = std::numeric_limits<double>::quiet_NaN();
    if (adjusted && i < adjusted->size() && (*adjusted)[i].is_number())
      value = (*adjusted)[i].get<double>();
    else if (closes[i].is_number())
      value = closes[i].get<double>();
    if (!std::isfinite(value) || value <= 0.0) continue;
    const auto timestamp = timestamps[i].get<long long>();
    history.prices.push_back({timestamp, date_from_timestamp(timestamp), value});
  }
  if (history.prices.empty())
    history.error = "No valid adjusted closing prices were available.";
  return history;
}

}  // namespace

MarketSnapshot MarketDataService::load(const std::string& period,
                                       const std::string& universe,
                                       std::size_t page,
                                       std::size_t page_size) {
  page_size = std::clamp<std::size_t>(page_size, 1, 50);
  page = std::max<std::size_t>(page, 1);
  const auto key = period + "|" + universe + "|" + std::to_string(page) +
                   "|" + std::to_string(page_size);
  {
    std::lock_guard lock(cache_mutex_);
    const auto found = cache_.find(key);
    if (found != cache_.end() &&
        std::chrono::steady_clock::now() - found->second.created <
            std::chrono::minutes(20)) {
      return *found->second.snapshot;
    }
  }
  auto snapshot = download_snapshot(period, universe, page, page_size);
  {
    std::lock_guard lock(cache_mutex_);
    cache_[key] = {std::chrono::steady_clock::now(), snapshot};
  }
  return *snapshot;
}

std::shared_ptr<MarketSnapshot> MarketDataService::download_snapshot(
    const std::string& period, const std::string& universe,
    std::size_t page, std::size_t page_size) {
  auto snapshot = std::make_shared<MarketSnapshot>();
  snapshot->period = period;
  const bool is_nifty500 = universe == "nifty500";
  const bool is_nifty50 = universe == "nifty50";
  const bool is_nse_other = universe == "nse_other";
  const auto requested_universe = universe;
  snapshot->universe = requested_universe;
  snapshot->universe_label = is_nifty500 ? "NIFTY 500"
      : is_nifty50 ? "NIFTY 50"
      : is_nse_other ? "Other NSE symbols (outside NIFTY 500)"
      : "All NSE equity-segment symbols";
  auto constituents = load_constituents(universe, snapshot->universe_warning);
  if (constituents.empty()) {
    snapshot->universe_count = 0;
    snapshot->total_pages = 1;
    if (snapshot->universe_warning.empty()) {
      snapshot->universe_warning = "The official " + snapshot->universe_label +
          " symbol list could not be retrieved. Retry or choose another universe.";
    }
    return snapshot;
  }

  snapshot->universe_count = constituents.size();
  snapshot->page_size = page_size;
  snapshot->total_pages = std::max<std::size_t>(
      1, (constituents.size() + page_size - 1) / page_size);
  if (page > snapshot->total_pages) {
    snapshot->universe_warning = "Requested page is outside the selected stock universe.";
    return snapshot;
  }
  snapshot->page = page;
  const auto begin = std::min<std::size_t>((page - 1) * page_size, constituents.size());
  const auto end = std::min<std::size_t>(begin + page_size, constituents.size());
  std::vector<std::string> page_tickers(
      constituents.begin() + static_cast<std::ptrdiff_t>(begin),
      constituents.begin() + static_cast<std::ptrdiff_t>(end));
  snapshot->benchmark = is_nifty50 ? "^NSEI" : "^CRSLDX";

  const auto benchmark_ticker = snapshot->benchmark;
  auto benchmark_future = std::async(std::launch::async, [&period, &benchmark_ticker] {
    return download_history(benchmark_ticker, period);
  });
  snapshot->stocks.resize(page_tickers.size());
  std::atomic_size_t next{0};
  const auto worker_count = std::min<std::size_t>(8, page_tickers.size());
  std::vector<std::thread> workers;
  workers.reserve(worker_count);
  for (std::size_t worker = 0; worker < worker_count; ++worker) {
    workers.emplace_back([&] {
      for (;;) {
        const auto index = next.fetch_add(1);
        if (index >= page_tickers.size()) break;
        snapshot->stocks[index] = download_history(page_tickers[index], period);
      }
    });
  }
  for (auto& worker : workers) worker.join();
  auto benchmark_history = benchmark_future.get();
  snapshot->benchmark_prices = std::move(benchmark_history.prices);
  if (snapshot->benchmark_prices.empty()) {
    if (!snapshot->universe_warning.empty()) snapshot->universe_warning += " ";
    snapshot->universe_warning +=
        "The selected NIFTY benchmark data could not be loaded. Forecasts may be available, but beta and market-relative metrics will be blank.";
  }
  return snapshot;
}

}  // namespace finpro
