#include "apt_db.h"

#include <algorithm>
#include <atomic>
#include <cctype>
#include <cmath>
#include <filesystem>
#include <fstream>
#include <mutex>
#include <sstream>
#include <thread>
#include <unordered_map>

#include "sim_data.h"

namespace efb {
namespace {

namespace fs = std::filesystem;

constexpr double kPi = 3.14159265358979323846;
constexpr double kEarthRadiusM = 6371008.8;
constexpr double kMToNm = 1.0 / 1852.0;

std::thread g_thread;
std::atomic<bool> g_cancel{false};
std::atomic<AptDbState> g_state{AptDbState::Loading};
std::mutex g_mutex;
std::vector<Airport> g_airports;                    // written once, before Ready
std::unordered_map<std::string, size_t> g_by_icao;  // upper-case id -> index

double rad(double d) { return d * kPi / 180.0; }

double distance_m(double lat1, double lon1, double lat2, double lon2) {
    const double dlat = rad(lat2 - lat1), dlon = rad(lon2 - lon1);
    const double a = std::sin(dlat / 2) * std::sin(dlat / 2) +
                     std::cos(rad(lat1)) * std::cos(rad(lat2)) * std::sin(dlon / 2) * std::sin(dlon / 2);
    return 2 * kEarthRadiusM * std::asin(std::min(1.0, std::sqrt(a)));
}

double bearing_deg(double lat1, double lon1, double lat2, double lon2) {
    const double y = std::sin(rad(lon2 - lon1)) * std::cos(rad(lat2));
    const double x = std::cos(rad(lat1)) * std::sin(rad(lat2)) -
                     std::sin(rad(lat1)) * std::cos(rad(lat2)) * std::cos(rad(lon2 - lon1));
    const double b = std::atan2(y, x) * 180.0 / kPi;
    return b < 0 ? b + 360.0 : b;
}

std::string upper(std::string s) {
    for (auto &c : s) c = static_cast<char>(std::toupper(static_cast<unsigned char>(c)));
    return s;
}

double to_d(const std::string &s) {
    try {
        return std::stod(s);
    } catch (...) {
        return 0.0;
    }
}

void finish_airport(Airport &a, std::vector<Airport> &out,
                    std::unordered_map<std::string, size_t> &index) {
    if (a.icao.empty() || a.runways.empty()) return;
    const std::string key = upper(a.icao);
    if (index.count(key)) return;  // an earlier scenery pack already has it
    double lat = 0, lon = 0;
    for (auto &r : a.runways) {
        auto &e0 = r.ends[0];
        auto &e1 = r.ends[1];
        const double len = distance_m(e0.lat, e0.lon, e1.lat, e1.lon);
        e0.heading_true = bearing_deg(e0.lat, e0.lon, e1.lat, e1.lon);
        e1.heading_true = bearing_deg(e1.lat, e1.lon, e0.lat, e0.lon);
        // A displaced threshold can be used for the takeoff roll but not to land.
        e0.tora_m = e1.tora_m = len;
        e0.lda_m = std::max(0.0, len - e0.displaced_m);
        e1.lda_m = std::max(0.0, len - e1.displaced_m);
        lat += (e0.lat + e1.lat) / 2;
        lon += (e0.lon + e1.lon) / 2;
    }
    a.lat = lat / a.runways.size();
    a.lon = lon / a.runways.size();
    index.emplace(key, out.size());
    out.push_back(std::move(a));
}

// apt.dat format: https://developer.x-plane.com/article/airport-data-apt-dat-12-00-file-format-specification/
//   1 <elev ft> <deprecated> <deprecated> <id> <name...>       land airport header
//   100 <width> <surface> <shoulder> <smooth> <centre> <edge> <signs>
//       then 9 fields per end: <name> <lat> <lon> <displaced m> <blast m> ...
void load_file(const fs::path &path, std::vector<Airport> &out,
               std::unordered_map<std::string, size_t> &index) {
    std::ifstream in(path, std::ios::binary);
    if (!in) return;
    std::string line;
    Airport cur;
    bool in_airport = false;
    std::vector<std::string> tok;
    size_t n = 0;
    while (std::getline(in, line)) {
        if ((++n & 0xFFFF) == 0 && g_cancel) return;
        if (line.empty()) continue;
        // Only rows 1, 16, 17 (headers), 99 (end) and 100 (runway) matter.
        const char c0 = line[0];
        if (c0 != '1' && c0 != '9') continue;
        const bool header = (line.compare(0, 2, "1 ") == 0 || line.compare(0, 3, "16 ") == 0 ||
                             line.compare(0, 3, "17 ") == 0);
        const bool runway = line.compare(0, 4, "100 ") == 0;
        const bool end = line.compare(0, 2, "99") == 0 && (line.size() == 2 || std::isspace(static_cast<unsigned char>(line[2])));
        if (!header && !runway && !end) continue;

        if (header || end) {
            if (in_airport) finish_airport(cur, out, index);
            cur = Airport{};
            in_airport = false;
            if (end) break;
        }
        if (!line.empty() && line.back() == '\r') line.pop_back();
        tok.clear();
        std::istringstream ss(line);
        std::string t;
        while (ss >> t) tok.push_back(t);

        if (header) {
            in_airport = tok[0] == "1" && tok.size() >= 5;  // land airports only
            if (!in_airport) continue;
            cur.elevation_ft = to_d(tok[1]);
            cur.icao = tok[4];
            for (size_t i = 5; i < tok.size(); ++i) {
                if (i > 5) cur.name += ' ';
                cur.name += tok[i];
            }
        } else if (runway && in_airport && tok.size() >= 26) {
            Runway r;
            r.width_m = to_d(tok[1]);
            r.surface = static_cast<int>(to_d(tok[2]));
            for (int e = 0; e < 2; ++e) {
                const size_t b = 8 + 9 * e;
                r.ends[e].name = tok[b];
                r.ends[e].lat = to_d(tok[b + 1]);
                r.ends[e].lon = to_d(tok[b + 2]);
                r.ends[e].displaced_m = to_d(tok[b + 3]);
            }
            cur.runways.push_back(std::move(r));
        }
    }
    if (in_airport) finish_airport(cur, out, index);
}

// Scenery packs in priority order, with the global airports where the
// *GLOBAL_AIRPORTS* marker says (X-Plane 12) or at the end.
std::vector<fs::path> apt_files(const fs::path &root) {
    std::vector<fs::path> files;
    const fs::path global = root / "Global Scenery" / "Global Airports" / "Earth nav data" / "apt.dat";
    bool global_added = false;
    std::ifstream ini(root / "Custom Scenery" / "scenery_packs.ini");
    std::string line;
    while (std::getline(ini, line)) {
        if (!line.empty() && line.back() == '\r') line.pop_back();
        const std::string prefix = "SCENERY_PACK ";
        if (line.compare(0, prefix.size(), prefix) != 0) continue;
        std::string rel = line.substr(prefix.size());
        if (rel == "*GLOBAL_AIRPORTS*") {
            files.push_back(global);
            global_added = true;
            continue;
        }
        fs::path p = fs::u8path(rel);
        if (p.is_relative()) p = root / p;
        files.push_back(p / "Earth nav data" / "apt.dat");
    }
    if (!global_added) files.push_back(global);
    return files;
}

void load_all(fs::path root) {
    std::vector<Airport> airports;
    std::unordered_map<std::string, size_t> index;
    airports.reserve(40000);
    for (const auto &f : apt_files(root)) {
        if (g_cancel) return;
        std::error_code ec;
        if (fs::exists(f, ec)) load_file(f, airports, index);
    }
    std::lock_guard<std::mutex> lock(g_mutex);
    g_airports = std::move(airports);
    g_by_icao = std::move(index);
    g_state = g_airports.empty() ? AptDbState::Failed : AptDbState::Ready;
}

}  // namespace

void apt_db_start(const std::string &xplane_root) {
    if (g_thread.joinable()) return;
    g_cancel = false;
    g_state = AptDbState::Loading;
    g_thread = std::thread(load_all, fs::u8path(xplane_root));
}

void apt_db_stop() {
    g_cancel = true;
    if (g_thread.joinable()) g_thread.join();
}

AptDbState apt_db_state() { return g_state; }

bool apt_db_find(const std::string &icao, Airport &out) {
    if (g_state != AptDbState::Ready) return false;
    std::lock_guard<std::mutex> lock(g_mutex);
    auto it = g_by_icao.find(upper(icao));
    if (it == g_by_icao.end()) return false;
    out = g_airports[it->second];
    return true;
}

bool apt_db_nearest(double lat, double lon, Airport &out, double *distance_nm) {
    if (g_state != AptDbState::Ready) return false;
    std::lock_guard<std::mutex> lock(g_mutex);
    const Airport *best = nullptr;
    double best_d = 1e30;
    for (const auto &a : g_airports) {
        // Cheap filter before the exact distance.
        if (std::abs(a.lat - lat) > 2.0) continue;
        const double d = distance_m(lat, lon, a.lat, a.lon);
        if (d < best_d) {
            best_d = d;
            best = &a;
        }
    }
    if (!best) return false;
    out = *best;
    if (distance_nm) *distance_nm = best_d * kMToNm;
    return true;
}

std::string to_json(const Airport &a, double distance_nm) {
    std::string out = "{\"icao\":";
    json_append_string(out, a.icao);
    out += ",\"name\":";
    json_append_string(out, a.name);
    out += ",\"elevFt\":";
    json_append_number(out, a.elevation_ft, 0);
    out += ",\"lat\":";
    json_append_number(out, a.lat, 6);
    out += ",\"lon\":";
    json_append_number(out, a.lon, 6);
    out += ",\"distanceNm\":";
    json_append_number(out, distance_nm, 1);
    out += ",\"runways\":[";
    bool first = true;
    for (const auto &r : a.runways) {
        for (const auto &e : r.ends) {
            if (!first) out += ',';
            first = false;
            out += "{\"name\":";
            json_append_string(out, e.name);
            out += ",\"lat\":";
            json_append_number(out, e.lat, 6);
            out += ",\"lon\":";
            json_append_number(out, e.lon, 6);
            out += ",\"headingTrue\":";
            json_append_number(out, e.heading_true, 1);
            out += ",\"toraM\":";
            json_append_number(out, e.tora_m, 0);
            out += ",\"ldaM\":";
            json_append_number(out, e.lda_m, 0);
            out += ",\"widthM\":";
            json_append_number(out, r.width_m, 0);
            out += ",\"surface\":";
            json_append_number(out, r.surface, 0);
            out += '}';
        }
    }
    out += "]}";
    return out;
}

}  // namespace efb
