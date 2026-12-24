#include "flight_log.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <ctime>
#include <deque>
#include <filesystem>
#include <fstream>
#include <iterator>
#include <system_error>

namespace efb {
namespace {

constexpr double kRowInterval = 5.0;      // seconds between rows
constexpr double kStoppedToClose = 60.0;  // stopped on the ground: flight over
constexpr size_t kMaxTaxiRows = 720;      // one hour of taxi before takeoff
constexpr size_t kMaxListed = 10;

std::string g_folder;
std::ofstream g_file;
std::deque<std::string> g_taxi;  // rows kept until the aircraft takes off
double g_last_row = -1e9;
double g_last_moving = 0.0;
double g_last_fuel = 0.0;

std::string only_alnum(const std::string &s) {
    std::string out;
    for (char c : s) {
        if ((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9')) out += c;
    }
    return out;
}

// flight_2026-12-24_1803_E195.csv: never a path.
bool is_flight_name(const std::string &name) {
    if (name.size() < 12 || name.size() > 64 || name.rfind("flight_", 0) != 0) return false;
    if (name.compare(name.size() - 4, 4, ".csv") != 0) return false;
    const std::string stem = name.substr(0, name.size() - 4);
    return std::all_of(stem.begin(), stem.end(), [](char c) {
        return c == '_' || c == '-' || !only_alnum(std::string(1, c)).empty();
    });
}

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
    g_file.open(folder / ("flight_" + std::string(stamp) + "_" + only_alnum(s.aircraft_icao) + ".csv"), std::ios::trunc);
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

std::vector<FlightFile> flight_log_list(const std::string &aircraft_icao) {
    namespace fs = std::filesystem;
    const std::string suffix = "_" + only_alnum(aircraft_icao) + ".csv";
    std::vector<FlightFile> out;
    std::error_code ec;
    for (fs::directory_iterator it(fs::u8path(g_folder), ec), end; !ec && it != end; it.increment(ec)) {
        const std::string name = it->path().filename().u8string();
        if (!is_flight_name(name) || name.size() <= suffix.size()) continue;
        if (name.compare(name.size() - suffix.size(), suffix.size(), suffix) != 0) continue;
        std::error_code size_ec;
        const std::uintmax_t bytes = it->file_size(size_ec);
        if (!size_ec) out.push_back({name, bytes});
    }
    // The date is in the name, so the newest is the last one alphabetically.
    std::sort(out.begin(), out.end(), [](const FlightFile &a, const FlightFile &b) { return a.name > b.name; });
    if (out.size() > kMaxListed) out.resize(kMaxListed);
    return out;
}

bool flight_log_read(const std::string &name, std::string &csv) {
    if (!is_flight_name(name)) return false;
    std::ifstream in(std::filesystem::u8path(g_folder) / name, std::ios::binary);
    if (!in) return false;
    csv.assign(std::istreambuf_iterator<char>(in), std::istreambuf_iterator<char>());
    return true;
}

}  // namespace efb
