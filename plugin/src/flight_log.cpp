#include "flight_log.h"

#include <algorithm>
#include <array>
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
constexpr double kLoadSettle = 2.0;       // seconds without changes: loading is over

// Without accents, so that any editor shows it right.
const char *const kMlwTemplate =
    "# Tus pesos maximos al aterrizaje (MLW) para el EFB.\r\n"
    "#\r\n"
    "# Para anadir un avion, abre este fichero con el Bloc de notas, escribe al final\r\n"
    "# una linea como la del ejemplo, sin la almohadilla, y guarda:\r\n"
    "#\r\n"
    "#   ICAO;MODELO;MTOW;MLW;FUENTE\r\n"
    "#   E195;E195 AR;52290;45800;EASA\r\n"
    "#\r\n"
    "# ICAO    codigo del avion, el que sale arriba a la derecha en el EFB\r\n"
    "# MODELO  el nombre que quieras\r\n"
    "# MTOW    peso maximo al despegue, en kg. Si no lo sabes, dejalo vacio\r\n"
    "# MLW     peso maximo al aterrizaje, en kg\r\n"
    "# FUENTE  de donde has sacado el dato. Puede ir vacio\r\n"
    "#\r\n"
    "# Si un avion tiene varias variantes, pon una linea para cada una: el EFB usa la de\r\n"
    "# MTOW mas parecido al de X-Plane. Lo que pongas aqui manda sobre la lista oficial\r\n"
    "# y no se pierde al actualizar el plugin. Para verlo en la tablet, abre DISPATCH.\r\n"
    "\r\n";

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

std::string local_time(const char *format) {
    const std::time_t now = std::time(nullptr);
    char text[32] = {};
    if (const std::tm *t = std::localtime(&now)) std::strftime(text, sizeof(text), format, t);
    return text;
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
    num(s.fms_left_nm, 1);
    return out + "\n";
}

void open_file(const SimSnapshot &s) {
    namespace fs = std::filesystem;
    std::error_code ec;
    const fs::path folder = fs::u8path(g_folder);
    fs::create_directories(folder, ec);
    g_file.open(folder / ("flight_" + local_time("%Y-%m-%d_%H%M") + "_" + only_alnum(s.aircraft_icao) + ".csv"), std::ios::trunc);
    g_file << "time_s,lat,lon,elev_ft,ias_kt,gs_kt,vs_fpm,fuel_kg,weight_kg,on_ground,flaps,gear,fms_nm\n";
    for (const auto &r : g_taxi) g_file << r;
    g_taxi.clear();
}

}  // namespace

void flight_log_init(const std::string &folder) {
    namespace fs = std::filesystem;
    g_folder = folder;
    std::error_code ec;
    const fs::path dir = fs::u8path(folder), path = dir / "mlw.csv";
    fs::create_directories(dir, ec);
    if (fs::exists(path, ec) || ec) return;  // the pilot's: never overwritten
    std::ofstream(path, std::ios::binary) << kMlwTemplate;
}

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

void load_log_update(const SimSnapshot &s) {
    using Load = std::array<double, kStations + 1>;
    static Load seen{}, written{};
    static double seen_at = 0.0;
    if (g_folder.empty() || !s.valid || !s.on_ground) return;

    Load now{};
    std::copy(s.stations_kg.begin(), s.stations_kg.end(), now.begin());
    now.back() = std::isfinite(s.payload_kg) ? s.payload_kg : 0.0;
    const auto same = [&now](const Load &old) {
        return std::equal(now.begin(), now.end(), old.begin(),
                          [](double a, double b) { return std::fabs(a - b) <= 1.0; });
    };
    // Some aircraft board little by little: wait until it stops changing.
    if (!same(seen)) {
        seen = now;
        seen_at = s.sim_time_s;
        return;
    }
    if (s.sim_time_s - seen_at < kLoadSettle || same(written)) return;
    written = now;

    namespace fs = std::filesystem;
    std::error_code ec;
    const fs::path folder = fs::u8path(g_folder), path = folder / "loads.csv";
    fs::create_directories(folder, ec);
    const bool is_new = !fs::exists(path, ec);
    std::ofstream out(path, std::ios::app);
    if (is_new) out << "date,aircraft,set_by_efb_kg,payload_kg,fuel_kg,weight_kg,cg_mac,s1,s2,s3,s4,s5,s6,s7,s8,s9\n";
    out << local_time("%Y-%m-%d %H:%M:%S") << ',' << only_alnum(s.aircraft_icao);
    const auto num = [&out](double v) {
        char buf[64];
        std::snprintf(buf, sizeof(buf), "%.1f", v);
        out << ',' << (std::isfinite(v) ? buf : "");
    };
    for (double v : {s.own_payload_kg, s.payload_kg, s.fuel_kg, s.weight_kg, s.cg_mac_pct}) num(v);
    for (float v : s.stations_kg) num(v);
    out << '\n';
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

bool mlw_file_read(std::string &csv) {
    std::ifstream in(std::filesystem::u8path(g_folder) / "mlw.csv", std::ios::binary);
    if (!in) return false;
    csv.assign(std::istreambuf_iterator<char>(in), std::istreambuf_iterator<char>());
    return true;
}

}  // namespace efb
