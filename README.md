# FinPro - NSE Stock Risk & Return

FinPro keeps NIFTY 500 predictions in a dedicated dashboard section and offers a separate paged screen for NSE equity-segment symbols outside that index. The C++ service downloads adjusted prices, estimates risk and return, serves a REST API, and hosts a browser dashboard. The browser dashboard is HTML/CSS/JavaScript and draws lazy-loaded per-stock charts with Chart.js; the data, API, market calculations, bootstrap and backtest are implemented in C++.

## Features

- Current NIFTY 50 or NIFTY 500 constituents are loaded from NSE Indices. If its live list is unavailable, NIFTY 50 has a built-in fallback; NIFTY 500 reports the provider issue rather than silently showing a smaller universe.
- The separate other-stocks screen subtracts current NIFTY 500 members from NSE's equity-segment master and SME list. Its size changes with exchange listings. This exchange list can include instruments beyond ordinary large-cap company shares, and third-party history coverage varies.
- NIFTY 500 is split into pages of 25 stocks (NIFTY 50 is one page), keeping each request within serverless runtime and provider limits. Yahoo Finance chart data is requested in parallel with a cap of eight concurrent stock downloads and cached for 20 minutes.
- Each stock displays a one-month direction, point return, predicted price, 90% historical range, adjusted-price chart and a walk-forward predicted-versus-actual price/deviation chart.
- Monthly walk-forward forecasts start with at least 252 earlier daily closes and predict the next 21 sessions. MAE and bias are calculated from those held-out targets. The dashboard labels short histories, missing validation and limited validation so a larger universe does not make weak data look more certain.
- Return drift is shrunk toward the risk-free rate using Newey-West HAC uncertainty. Forecast ranges use 12,000 five-day block-bootstrap paths to preserve short return clusters and non-normal tails.
- Historical risk metrics include EWMA and historical volatility, 1M historical VaR/CVaR, worst 1M loss, downside deviation, drawdown, beta, CAPM alpha, R-squared, Sharpe, Sortino and Treynor.
- REST API includes health, market metadata, paged universe screen, single-stock metrics and history, plus a lagged volatility-control simulation.
- CSV export, filters for price, forecast return, direction, volatility and history quality, risk-versus-return plot, per-stock charts and Docker deployment are included. CSV export follows the active filters on the current page.

No forecast model can ensure profit or prevent losses. Historical volatility and backtest accuracy can change across market regimes. Current index membership may cause survivorship bias. This project is for research and education, not personalized investment advice.

## Deploy on Vercel

The dashboard is served from `web/`, and the `api/` directory contains Vercel Node.js Functions for the existing health, markets, screen, metrics, history, and simulation endpoints. The `lib/` modules provide the same Newey-West drift shrinkage, EWMA risk, block-bootstrap ranges, walk-forward validation, and volatility-control simulation used by the C++ service. The C++ application and Docker deployment remain available for platforms that run a persistent native server; Vercel runs the serverless Node.js adapter. `vercel.json` explicitly selects the **Other** preset so Vercel does not auto-detect the native Dockerfile as a container deployment.

To deploy:

1. Import `neevsawant04-cmd/finpro` into Vercel.
2. Keep the project root as the repository root and the Framework Preset as **Other**.
3. Leave the Build Command empty. `vercel.json` already sets the output directory to `web` and configures function timeouts.
4. Deploy. No API key or environment variable is required for the public market-data endpoints.

For a local Vercel preview, install the Vercel CLI and run `vercel dev` from the repository root. The first screen request fetches the selected exchange/index constituent list and that page's daily data from upstream providers; subsequent identical requests are cached. Upstream availability and rate limits can affect which rows have data.

## Windows build

Install Visual Studio 2022 with the C++ desktop workload, CMake, Git, and vcpkg. Install curl through vcpkg:

    vcpkg install curl:x64-windows

From the repository folder, configure and build:

    cmake -S . -B build -DCMAKE_TOOLCHAIN_FILE=C:/vcpkg/scripts/buildsystems/vcpkg.cmake
    cmake --build build --config Release

Run the server:

    $env:PORT = "8000"
    .\build\Release\finpro.exe

Then open http://127.0.0.1:8000. CMake fetches cpp-httplib and nlohmann/json on the first configure, so the build machine needs internet access.

## Linux build

Install CMake, a C++20 compiler, Git, and libcurl development files. On Ubuntu:

    sudo apt-get update
    sudo apt-get install -y cmake g++ git libcurl4-openssl-dev
    cmake -S . -B build -DCMAKE_BUILD_TYPE=Release
    cmake --build build --parallel
    ctest --test-dir build --output-on-failure
    PORT=8000 ./build/finpro

Open http://127.0.0.1:8000.

## Docker and cloud hosting

The repository includes a multi-stage Dockerfile. Build and run:

    docker build -t finpro .
    docker run --rm -p 8000:8000 -e PORT=8000 finpro

The container listens on 0.0.0.0 and honors the host-provided PORT. Connect the GitHub repository to a Docker web-service host such as Render and deploy the included Dockerfile. Runtime compute capacity helps serve requests, but cannot make future prices statistically predictable; forecast quality depends on input data and out-of-sample validation.

## REST endpoints

- GET /api/health
- GET /api/markets
- GET /api/screen?period=5y&universe=nifty500&page=1&page_size=25&risk_free_rate=0.072
- GET /api/screen?period=5y&universe=nse_other&page=1&page_size=25&risk_free_rate=0.072
- `universe=nse_other` returns NSE equity-segment symbols outside current NIFTY 500 membership.
- GET /api/metrics/RELIANCE.NS?period=5y&universe=nifty500&page=1&page_size=25
- GET /api/history/RELIANCE.NS?period=5y&universe=nifty500&page=1&page_size=25
- GET /api/simulation/RELIANCE.NS?period=5y&universe=nifty500&page=1&page_size=25&target_volatility=0.15&cost_bps=10

The screen accepts 1y, 3y or 5y. NIFTY 500 is based on the official index universe ([NSE Indices](https://www.niftyindices.com/indices/equity/broad-based-indices/nifty-500)); the widest option reads the [NSE equity-segment list](https://www.nseindia.com/market-data/securities-available-for-trading) and separate SME list. Adding symbols broadens coverage; it does not improve any individual forecast. The per-stock method stays fixed, and history and walk-forward validation labels expose when the available evidence is thin. A symbol without historical prices remains in the response with status unavailable; successful stocks continue to be analyzed. Market-data availability and request limits are controlled by the upstream provider.
