FROM ubuntu:24.04 AS build
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates cmake g++ git libcurl4-openssl-dev make && \
    rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY . .
RUN cmake -S . -B build -DCMAKE_BUILD_TYPE=Release -DBUILD_TESTING=OFF && \
    cmake --build build --config Release --parallel 2

FROM ubuntu:24.04
ENV DEBIAN_FRONTEND=noninteractive PORT=8000 HOST=0.0.0.0 FINPRO_WEB_ROOT=/app/web
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates libcurl4 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /src/build/finpro /app/finpro
COPY web /app/web
EXPOSE 8000
ENTRYPOINT ["/app/finpro"]

