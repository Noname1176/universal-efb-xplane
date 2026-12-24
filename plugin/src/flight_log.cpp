#include "flight_log.h"

#include <cmath>
#include <cstdio>
#include <ctime>
#include <deque>
#include <filesystem>
#include <fstream>
#include <system_error>

namespace efb {
namespace {

constexpr double kRowInterval = 5.0;      // seconds between rows
constexpr double kStoppedToClose = 60.0;  // stopped on the ground: flight over
constexpr size_t kMaxTaxiRows = 720;      // one hour of taxi before takeoff

std::string g_folder;
std::ofstream g_file;
std::deque<std::string> g_taxi;  // rows kept until the aircraft takes off
double g_last_row = -1e9;
double g_last_moving = 0.0;
double g_last_fuel = 0.0;

std::string row(const SimSnapshot &s) {
    std::string out;
    auto num = [&out](double v, int decimals) {
        if (!out.empty()) out += ',';
        char buf[64];
        std::snprintf(buf, sizeof(buf), "%.*f", decimals, v);
        if (std::isfinite(v)) out += buf;
    };
    num(s.sim_time_s, 1);
    num(s.latitude_deg, 5);
    num(s.longitude_deg, 5);
    num(s.elevation_ft, 0);
    num(s.ias_kt, 0);
    num(s.gs_kt, 0);
    num(s.vs_fpm, 0);
    num(s.fuel_kg, 1);
    num(s.weight_kg, 0);
    num(s.on_ground ? 1 : 0, 0);
    num(s.flaps, 2);
    num(s.gear, 1);
    return out + "\n";
}

void open_file(const SimSnapshot &s) {
    namespace fs = std::filesystem;
    std::error_code ec;
    const fs::path folder = fs::u8path(g_folder);
    fs::create_directories(folder, ec);
    const std::time_t now = std::time(nullptr);
    char stamp[32] = {};
    if (const std::tm *t = std::localtime(&now)) std::strftime(stamp, sizeof(stamp), "%Y-%m-%d_%H%M", t);
    std::string type;
    for (char c : s.aircraft_icao) {
        if ((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9')) type += c;
    }
    g_file.open(folder / ("flight_" + std::string(stamp) + "_" + type + ".csv"), std::ios::trunc);
    g_file << "time_s,lat,lon,elev_ft,ias_kt,gs_kt,vs_fpm,fuel_kg,weight_kg,on_ground,flaps,gear\n";
    for (const auto &r : g_taxi) g_file << r;
    g_taxi.clear();
}

}  // namespace

void flight_log_init(const std::string &folder) { g_folder = folder; }

void flight_log_update(const SimSnapshot &s) {
    if (g_folder.empty() || !s.valid) return;
    if (!s.on_ground || s.gs_kt > 1.0) g_last_moving = s.sim_time_s;
    if (s.sim_time_s - g_last_row < kRowInterval) return;
    g_last_row = s.sim_time_s;

    const bool burning = s.fuel_kg < g_last_fuel;  // engines or APU running
    g_last_fuel = s.fuel_kg;
    const bool stopped = s.sim_time_s - g_last_moving > kStoppedToClose;
    if (g_file.is_open()) {
        g_file << row(s) << std::flush;
        if (stopped) g_file.close();
    } else if (!s.on_ground) {
        open_file(s);
        g_file << row(s) << std::flush;
    } else if (!stopped || burning) {
        g_taxi.push_back(row(s));
        if (g_taxi.size() > kMaxTaxiRows) g_taxi.pop_front();
    }
}

}  // namespace efb
