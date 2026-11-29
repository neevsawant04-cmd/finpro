cmake_minimum_required(VERSION 3.25)
project(finpro VERSION 1.0.0 LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
set(HTTPLIB_INSTALL OFF CACHE BOOL "" FORCE)
set(JSON_BuildTests OFF CACHE INTERNAL "")

include(FetchContent)
FetchContent_Declare(
  cpp_httplib
  GIT_REPOSITORY https://github.com/yhirose/cpp-httplib.git
  GIT_TAG v0.69.0
  GIT_SHALLOW TRUE
)
FetchContent_MakeAvailable(cpp_httplib)

FetchContent_Declare(
  nlohmann_json
  URL https://github.com/nlohmann/json/releases/download/v3.12.0/json.tar.xz
  DOWNLOAD_EXTRACT_TIMESTAMP TRUE
)
FetchContent_MakeAvailable(nlohmann_json)

find_package(CURL REQUIRED)
find_package(Threads REQUIRED)

add_executable(finpro
  src/main.cpp
  src/data_loader.cpp
  src/forecast.cpp
  src/server.cpp
)
target_include_directories(finpro PRIVATE include)
target_link_libraries(finpro PRIVATE
  httplib::httplib
  nlohmann_json::nlohmann_json
  CURL::libcurl
  Threads::Threads
)
target_compile_definitions(finpro PRIVATE FINPRO_WEB_DIR="${CMAKE_CURRENT_SOURCE_DIR}/web")

if(MSVC)
  target_compile_options(finpro PRIVATE /W4 /permissive- /utf-8)
else()
  target_compile_options(finpro PRIVATE -Wall -Wextra -Wpedantic)
endif()

include(CTest)
if(BUILD_TESTING)
  add_executable(finpro_forecast_test tests/forecast_test.cpp src/forecast.cpp)
  target_include_directories(finpro_forecast_test PRIVATE include)
  target_link_libraries(finpro_forecast_test PRIVATE nlohmann_json::nlohmann_json)
  add_test(NAME forecast_synthetic_history COMMAND finpro_forecast_test)
endif()

