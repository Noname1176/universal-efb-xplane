cmake_minimum_required(VERSION 3.20)
# Versions are R.V.BBB: R = release, V = update of that release, BBB = internal
# beta number. Set R.V here; CI passes the beta number as -DEFB_BUILD=<n>.
project(UniversalEFB VERSION 0.1 LANGUAGES CXX)
# Internal betas show a "b" before the number (0.1.b2) so nobody takes them for
# a public update; public builds (EFB_BUILD 0) are plain R.V.0.
set(EFB_BUILD "0" CACHE STRING "Internal beta number (0 = public build)")
if(EFB_BUILD STREQUAL "0")
  set(EFB_VERSION "${PROJECT_VERSION_MAJOR}.${PROJECT_VERSION_MINOR}.0")
else()
  set(EFB_VERSION "${PROJECT_VERSION_MAJOR}.${PROJECT_VERSION_MINOR}.b${EFB_BUILD}")
endif()

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_VISIBILITY_PRESET hidden)
set(CMAKE_POSITION_INDEPENDENT_CODE ON)
# Windows: link the C++ runtime statically so no extra DLLs are needed.
set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")
# macOS: one plugin for Intel and Apple Silicon.
if(APPLE AND NOT CMAKE_OSX_ARCHITECTURES)
  set(CMAKE_OSX_ARCHITECTURES "arm64;x86_64" CACHE STRING "" FORCE)
endif()

include(FetchContent)

# --- X-Plane SDK ------------------------------------------------------------
# Pass -DXPLANE_SDK_DIR=/path/to/SDK to use a local copy. Otherwise the SDK is
# downloaded from developer.x-plane.com.
set(XPLANE_SDK_URL
    "https://developer.x-plane.com/wp-content/plugins/code-sample-generation/sdk_zip_files/XPSDK411.zip"
    CACHE STRING "URL of the X-Plane SDK zip")
set(XPLANE_SDK_DIR "" CACHE PATH "Path to an extracted X-Plane SDK (folder that contains CHeaders/)")

if(NOT XPLANE_SDK_DIR)
  FetchContent_Declare(xplane_sdk URL ${XPLANE_SDK_URL} DOWNLOAD_EXTRACT_TIMESTAMP TRUE)
  FetchContent_MakeAvailable(xplane_sdk)
  set(XPLANE_SDK_DIR ${xplane_sdk_SOURCE_DIR})
endif()

if(NOT EXISTS "${XPLANE_SDK_DIR}/CHeaders/XPLM/XPLMPlugin.h")
  message(FATAL_ERROR "X-Plane SDK not found in '${XPLANE_SDK_DIR}'")
endif()

# --- cpp-httplib (HTTP + WebSocket server, header-only) ---------------------
FetchContent_Declare(httplib
  GIT_REPOSITORY https://github.com/yhirose/cpp-httplib.git
  GIT_TAG v0.72.0
  GIT_SHALLOW TRUE)
set(HTTPLIB_COMPILE OFF CACHE BOOL "" FORCE)
set(HTTPLIB_INSTALL OFF CACHE BOOL "" FORCE)
set(HTTPLIB_REQUIRE_OPENSSL OFF CACHE BOOL "" FORCE)
set(HTTPLIB_USE_OPENSSL_IF_AVAILABLE OFF CACHE BOOL "" FORCE)
set(HTTPLIB_USE_ZLIB_IF_AVAILABLE OFF CACHE BOOL "" FORCE)
set(HTTPLIB_USE_BROTLI_IF_AVAILABLE OFF CACHE BOOL "" FORCE)
set(HTTPLIB_USE_ZSTD_IF_AVAILABLE OFF CACHE BOOL "" FORCE)
FetchContent_MakeAvailable(httplib)

# --- Plugin -----------------------------------------------------------------
add_library(UniversalEFB MODULE
  src/plugin.cpp
  src/sim_data.cpp
  src/flight_log.cpp
  src/fms_route.cpp
  src/apt_db.cpp
  src/server.cpp)

target_include_directories(UniversalEFB PRIVATE
  ${XPLANE_SDK_DIR}/CHeaders/XPLM)
target_link_libraries(UniversalEFB PRIVATE httplib::httplib)
target_compile_definitions(UniversalEFB PRIVATE
  XPLM200=1 XPLM210=1 XPLM300=1 XPLM301=1 XPLM303=1 XPLM400=1
  EFB_VERSION="${EFB_VERSION}")

set_target_properties(UniversalEFB PROPERTIES PREFIX "" SUFFIX ".xpl")

if(WIN32)
  target_compile_definitions(UniversalEFB PRIVATE
    IBM=1 NOMINMAX WIN32_LEAN_AND_MEAN _WIN32_WINNT=0x0A00 _CRT_SECURE_NO_WARNINGS)
  if(MSVC)
    target_compile_options(UniversalEFB PRIVATE /utf-8 /Zc:__cplusplus /W3)
  endif()
  target_link_libraries(UniversalEFB PRIVATE
    ${XPLANE_SDK_DIR}/Libraries/Win/XPLM_64.lib ws2_32)
  set(EFB_PLATFORM_DIR win_x64)
elseif(APPLE)
  target_compile_definitions(UniversalEFB PRIVATE APL=1)
  target_link_options(UniversalEFB PRIVATE
    -F${XPLANE_SDK_DIR}/Libraries/Mac -framework XPLM)
  set(EFB_PLATFORM_DIR mac_x64)
else()
  target_compile_definitions(UniversalEFB PRIVATE LIN=1)
  # XPLM symbols are resolved by X-Plane when the plugin is loaded.
  target_link_options(UniversalEFB PRIVATE -Wl,--no-undefined -Wl,--unresolved-symbols=ignore-all)
  find_package(Threads REQUIRED)
  target_link_libraries(UniversalEFB PRIVATE Threads::Threads)
  set(EFB_PLATFORM_DIR lin_x64)
endif()

# `cmake --install build --prefix <X-Plane>/Resources/plugins` produces:
#   UniversalEFB/<platform>/UniversalEFB.xpl
#   UniversalEFB/web/...
install(TARGETS UniversalEFB LIBRARY DESTINATION UniversalEFB/${EFB_PLATFORM_DIR})
install(DIRECTORY ${CMAKE_CURRENT_SOURCE_DIR}/../web/ DESTINATION UniversalEFB/web)

# The version, so the installed folder says which build it is.
file(WRITE ${CMAKE_CURRENT_BINARY_DIR}/VERSION.txt "${EFB_VERSION}\n")
install(FILES ${CMAKE_CURRENT_BINARY_DIR}/VERSION.txt DESTINATION UniversalEFB)
