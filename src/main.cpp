#include "finpro/server.hpp"

#include <cstdlib>
#include <iostream>
#include <string>

#ifndef FINPRO_WEB_DIR
#define FINPRO_WEB_DIR "web"
#endif

int main() {
  const char* host_env = std::getenv("HOST");
  const char* port_env = std::getenv("PORT");
  const char* web_env = std::getenv("FINPRO_WEB_ROOT");
  const std::string host = host_env && *host_env ? host_env : "0.0.0.0";
  int port = 8000;
  if (port_env && *port_env) {
    try {
      port = std::stoi(port_env);
    } catch (const std::exception&) {
      std::cerr << "PORT must be a valid integer.\n";
      return 2;
    }
  }

  finpro::MarketDataService market_data;
  std::cout << "FinPro NSE server starting on " << host << ':' << port << '\n';
  const std::string web_root = web_env && *web_env ? web_env : FINPRO_WEB_DIR;
  finpro::run_server(market_data, host, port, web_root);
  return 0;
}

