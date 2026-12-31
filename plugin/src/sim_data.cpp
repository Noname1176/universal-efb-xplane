#include "sim_data.h"

#include <chrono>
#include <cmath>
#include <condition_variable>
#include <cstdio>
#include <cstring>
#include <initializer_list>
#include <algorithm>
#include <limits>
#include <mutex>

#include "XPLMDataAccess.h"
#include "fms_route.h"

namespace efb {
namespace {

constexpr double kMpsToKt = 1.943844;
constexpr double kMToFt = 3.28084;
constexpr double kNaN = std::numeric_limits<double>::quiet_NaN();
constexpr double kPi = 3.14159265358979323846;

// A dataref plus the factor that converts its value to our units. Some
// values moved between X-Plane 11 and 12, so we try several names and keep
// the first one that exists.
struct Ref {
    XPLMDataRef ref = nullptr;
    double scale = 1.0;
};

struct Candidate {
    const char *name;
    double scale;
};

Ref find_ref(std::initializer_list<Candidate> candidates) {
    for (const auto &c : candidates) {
        if (XPLMDataRef r = XPLMFindDataRef(c.name)) return {r, c.scale};
    }
    return {};
}

Ref find_ref(const char *name) { return find_ref({{name, 1.0}}); }

// Reads a number whatever its type; arrays give their first element.
double read(const Ref &r, double fallback = kNaN) {
    if (!r.ref) return fallback;
    const XPLMDataTypeID t = XPLMGetDataRefTypes(r.ref);
    double v = fallback;
    if (t & xplmType_Double) {
        v = XPLMGetDatad(r.ref);
    } else if (t & xplmType_Float) {
        v = XPLMGetDataf(r.ref);
    } else if (t & xplmType_Int) {
        v = XPLMGetDatai(r.ref);
    } else if (t & xplmType_FloatArray) {
        float f = 0.0f;
        if (XPLMGetDatavf(r.ref, &f, 0, 1) == 1) v = f;
    } else if (t & xplmType_IntArray) {
        int i = 0;
        if (XPLMGetDatavi(r.ref, &i, 0, 1) == 1) v = i;
    }
    return v * r.scale;
}

struct Refs {
    Ref sim_time, lat, lon, elevation, alt_ind, baro_set, ias, gs, hdg_mag, hdg_true, vs,
        weight, fuel, payload, cg_mac, on_ground, flaps, gear;
    XPLMDataRef icao = nullptr;
    // Weather
    Ref oat, qnh, wind_x, wind_z, wind_dir, wind_speed;
    // Aircraft
    Ref vso, vs_clean, mtow, empty, engines, engine_type, tmax, pmax;
    // Loading
    Ref fuel_capacity;
    XPLMDataRef tanks = nullptr, tank_ratio = nullptr, station_max = nullptr, stations = nullptr;
};

Refs g_refs;
std::mutex g_mutex;
SimSnapshot g_latest;

std::string get_string(XPLMDataRef r) {
    if (!r) return {};
    char buf[64] = {};
    int n = XPLMGetDatab(r, buf, 0, sizeof(buf) - 1);
    if (n < 0) n = 0;
    return std::string(buf, strnlen(buf, static_cast<size_t>(n)));
}

double wrap360(double deg) {
    deg = std::fmod(deg, 360.0);
    return deg < 0 ? deg + 360.0 : deg;
}

// --- Distance flown ----------------------------------------------------------
// Measured from positions, so it is right with accelerated time and does not
// depend on a tablet being awake.

}  // namespace

double distance_nm(double lat1, double lon1, double lat2, double lon2) {
    constexpr double r = kPi / 180.0;
    const double a = std::pow(std::sin((lat2 - lat1) * r / 2), 2) +
                     std::cos(lat1 * r) * std::cos(lat2 * r) * std::pow(std::sin((lon2 - lon1) * r / 2), 2);
    return 2.0 * 3440.065 * std::asin(std::min(1.0, std::sqrt(a)));
}

namespace {

void track_flight(SimSnapshot &s) {
    constexpr double kJumpNm = 5.0;        // moved by the user, not flown
    constexpr double kGroundSeconds = 10.0;  // shorter contacts are bounces
    static double lat = kNaN, lon = kNaN, ground_since = kNaN;
    static double flown = kNaN, takeoff_fuel = kNaN;

    const double step = std::isfinite(lat) ? distance_nm(lat, lon, s.latitude_deg, s.longitude_deg) : 0.0;
    lat = s.latitude_deg;
    lon = s.longitude_deg;
    if (step > kJumpNm) flown = takeoff_fuel = ground_since = kNaN;
    if (s.on_ground) {
        if (!std::isfinite(ground_since)) ground_since = s.sim_time_s;
    } else {
        if (s.sim_time_s - ground_since > kGroundSeconds) {  // false for NaN
            flown = 0.0;
            takeoff_fuel = s.fuel_kg;
        }
        ground_since = kNaN;
        flown += step <= kJumpNm ? step : 0.0;
    }
    s.flown_nm = flown;
    s.takeoff_fuel_kg = takeoff_fuel;
}

// --- Loading the aircraft ---------------------------------------------------
// Web requests arrive on server threads but datarefs can only be written on
// the main one: sim_load() leaves the request here, sim_data_update() carries
// it out and, kSettle later, reports what the sim really has.

using Clock = std::chrono::steady_clock;
constexpr int kTanks = 9;
constexpr auto kSettle = std::chrono::milliseconds(1000);
constexpr auto kLoadTimeout = std::chrono::seconds(4);

enum class LoadPhase { Idle, Requested, Written, Done };
std::mutex g_load_mutex;
std::condition_variable g_load_cv;
LoadPhase g_load_phase = LoadPhase::Idle;
bool g_load_restore = false;
double g_load_payload = 0.0, g_load_fuel = 0.0;
Clock::time_point g_load_written;
LoadResult g_load_result;

// Main thread only. g_kept is the load the aircraft, or its own tablet, had
// before ours replaced it: the EFB can switch between the two.
struct KeptLoad {
    double payload = kNaN, fuel = kNaN;
    float stations[kStations] = {}, tanks[kTanks] = {};
};
double g_own_payload = kNaN;
KeptLoad g_kept;

KeptLoad current_load(const SimSnapshot &s) {
    KeptLoad k;
    k.payload = s.payload_kg;
    k.fuel = s.fuel_kg;
    std::copy(s.stations_kg.begin(), s.stations_kg.end(), k.stations);
    if (g_refs.tanks) XPLMGetDatavf(g_refs.tanks, k.tanks, 0, kTanks);
    return k;
}

bool load_is_ours(const SimSnapshot &s) { return std::fabs(s.payload_kg - g_own_payload) < 2.0; }

LoadResult write_load(const SimSnapshot &s, double payload, double fuel) {
    LoadResult r;
    auto fail = [&r](const char *error, double limit = 0.0) {
        r.error = error;
        r.limit_kg = limit;
        return r;
    };
    if (!s.on_ground || s.gs_kt > 1.0) return fail("not_stopped");
    if (!g_refs.payload.ref || !XPLMCanWriteDataRef(g_refs.payload.ref) || !g_refs.tanks ||
        !XPLMCanWriteDataRef(g_refs.tanks) || !g_refs.tank_ratio) {
        return fail("unsupported");
    }

    float station_max[kStations] = {};
    if (g_refs.station_max) XPLMGetDatavf(g_refs.station_max, station_max, 0, kStations);
    double payload_max = 0.0;
    for (float m : station_max) payload_max += std::max(0.0f, m);
    if (payload_max > 0.0 && payload > payload_max + 1.0) return fail("over_payload", payload_max);

    const double capacity = read(g_refs.fuel_capacity);
    if (capacity > 0.0 && fuel > capacity + 1.0) return fail("over_fuel", capacity);

    const double empty = s.weight_kg - s.fuel_kg - s.payload_kg;
    if (s.acf.mtow_kg > 0.0 && empty + payload + fuel > s.acf.mtow_kg + 1.0) {
        return fail("over_mtow", s.acf.mtow_kg);
    }

    // Fill every tank in proportion to its size.
    float ratio[kTanks] = {}, tanks[kTanks] = {};
    XPLMGetDatavf(g_refs.tank_ratio, ratio, 0, kTanks);
    double total_ratio = 0.0;
    for (float x : ratio) total_ratio += std::max(0.0f, x);
    if (!(total_ratio > 0.0)) return fail("unsupported");
    for (int i = 0; i < kTanks; ++i) {
        tanks[i] = static_cast<float>(fuel * std::max(0.0f, ratio[i]) / total_ratio);
    }
    // X-Plane shares m_fixed out among the aircraft's payload stations.
    XPLMSetDataf(g_refs.payload.ref, static_cast<float>(payload));
    XPLMSetDatavf(g_refs.tanks, tanks, 0, kTanks);
    return r;
}

LoadResult write_kept_load(const SimSnapshot &s) {
    LoadResult r;
    if (!load_is_ours(s) || !std::isfinite(g_kept.payload)) return r;
    if (!s.on_ground || s.gs_kt > 1.0) {
        r.error = "not_stopped";
        return r;
    }
    if (!g_refs.payload.ref || !XPLMCanWriteDataRef(g_refs.payload.ref) || !g_refs.tanks ||
        !XPLMCanWriteDataRef(g_refs.tanks)) {
        r.error = "unsupported";
        return r;
    }
    double sum = 0.0;
    for (float m : g_kept.stations) sum += m;
    if (g_refs.stations && XPLMCanWriteDataRef(g_refs.stations) && std::fabs(sum - g_kept.payload) < 2.0) {
        // X-Plane works out m_fixed and the CG from the stations.
        XPLMSetDatavf(g_refs.stations, g_kept.stations, 0, kStations);
    } else {
        XPLMSetDataf(g_refs.payload.ref, static_cast<float>(g_kept.payload));
    }
    XPLMSetDatavf(g_refs.tanks, g_kept.tanks, 0, kTanks);
    g_own_payload = kNaN;
    g_kept = {};
    return r;
}

void load_step(const SimSnapshot &s) {
    std::lock_guard<std::mutex> lock(g_load_mutex);
    if (g_load_phase == LoadPhase::Requested) {
        if (g_load_restore) {
            g_load_result = write_kept_load(s);
        } else {
            const KeptLoad before = load_is_ours(s) ? g_kept : current_load(s);
            g_load_result = write_load(s, g_load_payload, g_load_fuel);
            if (g_load_result.error.empty()) {
                g_kept = before;
                g_own_payload = g_load_payload;
            }
        }
        g_load_written = Clock::now();
        g_load_phase = g_load_result.error.empty() ? LoadPhase::Written : LoadPhase::Done;
    } else if (g_load_phase == LoadPhase::Written && Clock::now() - g_load_written >= kSettle) {
        g_load_result.payload_kg = s.payload_kg;
        g_load_result.fuel_kg = s.fuel_kg;
        g_load_phase = LoadPhase::Done;
    }
    if (g_load_phase == LoadPhase::Done) g_load_cv.notify_all();
}

// Leaves the request for the main thread and waits for it.
LoadResult request_load(bool restore, double payload_kg, double fuel_kg) {
    LoadResult r;
    if (!sim_data_latest().valid) {
        r.error = "not_ready";
        return r;
    }
    std::unique_lock<std::mutex> lock(g_load_mutex);
    if (g_load_phase != LoadPhase::Idle) {
        r.error = "busy";
        return r;
    }
    g_load_restore = restore;
    g_load_payload = payload_kg;
    g_load_fuel = fuel_kg;
    g_load_phase = LoadPhase::Requested;
    if (g_load_cv.wait_for(lock, kLoadTimeout, [] { return g_load_phase == LoadPhase::Done; })) {
        r = g_load_result;
    } else {
        r.error = "timeout";
    }
    g_load_phase = LoadPhase::Idle;  // also drops a request nobody carried out
    return r;
}

}  // namespace

LoadResult sim_load(double payload_kg, double fuel_kg) {
    if (!std::isfinite(payload_kg) || !std::isfinite(fuel_kg) || payload_kg < 0 || fuel_kg < 0) {
        LoadResult r;
        r.error = "bad_value";
        return r;
    }
    return request_load(false, payload_kg, fuel_kg);
}

LoadResult sim_restore_load() { return request_load(true, 0.0, 0.0); }

void sim_data_aircraft_loaded() {
    g_own_payload = kNaN;
    g_kept = {};
}

void sim_data_init() {
    g_refs.sim_time = find_ref("sim/time/total_running_time_sec");
    g_refs.icao = XPLMFindDataRef("sim/aircraft/view/acf_ICAO");
    g_refs.lat = find_ref("sim/flightmodel/position/latitude");
    g_refs.lon = find_ref("sim/flightmodel/position/longitude");
    g_refs.elevation = find_ref({{"sim/flightmodel/position/elevation", kMToFt}});
    g_refs.alt_ind = find_ref("sim/cockpit2/gauges/indicators/altitude_ft_pilot");
    g_refs.baro_set = find_ref({{"sim/cockpit2/gauges/actuators/barometer_setting_in_hg_pilot", 33.8639}});
    g_refs.ias = find_ref("sim/flightmodel/position/indicated_airspeed");
    g_refs.gs = find_ref({{"sim/flightmodel/position/groundspeed", kMpsToKt}});
    g_refs.hdg_mag = find_ref("sim/flightmodel/position/mag_psi");
    g_refs.hdg_true = find_ref("sim/flightmodel/position/psi");
    g_refs.vs = find_ref("sim/flightmodel/position/vh_ind_fpm");
    g_refs.weight = find_ref("sim/flightmodel/weight/m_total");
    g_refs.fuel = find_ref("sim/flightmodel/weight/m_fuel_total");
    g_refs.payload = find_ref("sim/flightmodel/weight/m_fixed");
    g_refs.cg_mac = find_ref("sim/flightmodel2/misc/cg_offset_z_mac");  // X-Plane 12
    g_refs.on_ground = find_ref("sim/flightmodel/failures/onground_any");
    g_refs.flaps = find_ref({{"sim/flightmodel2/controls/flap1_deploy_ratio", 1.0},
                             {"sim/flightmodel/controls/flaprat", 1.0}});
    g_refs.gear = find_ref("sim/flightmodel2/gear/deploy_ratio");

    // Weather. X-Plane 12 names first, then the X-Plane 11 ones.
    g_refs.oat = find_ref({{"sim/weather/aircraft/temperature_ambient_deg_c", 1.0},
                           {"sim/weather/temperature_ambient_c", 1.0}});
    g_refs.qnh = find_ref({{"sim/weather/aircraft/qnh_pas", 0.01},
                           {"sim/weather/region/sealevel_pressure_pas", 0.01},
                           {"sim/weather/barometer_sealevel_inhg", 33.8639}});
    // Wind as a vector (m/s, OpenGL axes: +x east, -z north) ...
    g_refs.wind_x = find_ref({{"sim/weather/aircraft/wind_now_x_msc", 1.0},
                              {"sim/weather/wind_now_x_msc", 1.0}});
    g_refs.wind_z = find_ref({{"sim/weather/aircraft/wind_now_z_msc", 1.0},
                              {"sim/weather/wind_now_z_msc", 1.0}});
    // ... or as direction and speed of the lowest layer.
    g_refs.wind_dir = find_ref({{"sim/weather/aircraft/wind_direction_degt", 1.0},
                                {"sim/weather/wind_direction_degt", 1.0}});
    g_refs.wind_speed = find_ref({{"sim/weather/aircraft/wind_speed_kts", 1.0},
                                  {"sim/weather/wind_speed_kt", 1.0}});

    // Aircraft (Plane Maker).
    g_refs.vso = find_ref("sim/aircraft/view/acf_Vso");
    g_refs.vs_clean = find_ref("sim/aircraft/view/acf_Vs");
    g_refs.mtow = find_ref("sim/aircraft/weight/acf_m_max");
    g_refs.empty = find_ref("sim/aircraft/weight/acf_m_empty");
    g_refs.engines = find_ref("sim/aircraft/engine/acf_num_engines");
    g_refs.engine_type = find_ref("sim/aircraft/prop/acf_en_type");
    g_refs.tmax = find_ref("sim/aircraft/engine/acf_tmax");
    g_refs.pmax = find_ref("sim/aircraft/engine/acf_pmax");

    g_refs.fuel_capacity = find_ref("sim/aircraft/weight/acf_m_fuel_tot");
    g_refs.tanks = XPLMFindDataRef("sim/flightmodel/weight/m_fuel");
    g_refs.tank_ratio = XPLMFindDataRef("sim/aircraft/overflow/acf_tank_rat");
    g_refs.station_max = XPLMFindDataRef("sim/aircraft/weight/acf_m_station_max");
    g_refs.stations = XPLMFindDataRef("sim/flightmodel/weight/m_stations");
}

void sim_data_update() {
    SimSnapshot s;
    s.valid = true;
    s.sim_time_s = read(g_refs.sim_time, 0.0);
    s.aircraft_icao = get_string(g_refs.icao);
    s.latitude_deg = read(g_refs.lat, 0.0);
    s.longitude_deg = read(g_refs.lon, 0.0);
    s.elevation_ft = read(g_refs.elevation, 0.0);
    s.altitude_ft = read(g_refs.alt_ind, 0.0);
    s.baro_setting_hpa = read(g_refs.baro_set);
    s.ias_kt = read(g_refs.ias, 0.0);
    s.gs_kt = read(g_refs.gs, 0.0);
    s.heading_mag_deg = read(g_refs.hdg_mag, 0.0);
    s.heading_true_deg = read(g_refs.hdg_true, 0.0);
    s.vs_fpm = read(g_refs.vs, 0.0);
    s.weight_kg = read(g_refs.weight, 0.0);
    s.fuel_kg = read(g_refs.fuel);
    s.payload_kg = read(g_refs.payload);
    if (g_refs.stations) XPLMGetDatavf(g_refs.stations, s.stations_kg.data(), 0, kStations);
    s.own_payload_kg = g_own_payload;  // before load_step, so both change in the same update
    s.kept_payload_kg = g_kept.payload;
    s.kept_fuel_kg = g_kept.fuel;
    s.cg_mac_pct = read(g_refs.cg_mac);
    if (!(s.cg_mac_pct > 0.0 && s.cg_mac_pct < 60.0)) s.cg_mac_pct = kNaN;
    s.on_ground = read(g_refs.on_ground, 0.0) != 0.0;
    s.flaps = read(g_refs.flaps);
    s.gear = read(g_refs.gear);

    s.oat_c = read(g_refs.oat);
    s.qnh_hpa = read(g_refs.qnh);
    if (!(s.qnh_hpa > 800.0 && s.qnh_hpa < 1100.0)) s.qnh_hpa = kNaN;

    const double wx = read(g_refs.wind_x), wz = read(g_refs.wind_z);
    if (std::isfinite(wx) && std::isfinite(wz)) {
        // The vector points where the air goes; pilots want where it comes from.
        const double to_deg = std::atan2(wx, -wz) * 180.0 / kPi;
        s.wind_kt = std::hypot(wx, wz) * kMpsToKt;
        s.wind_dir_true_deg = wrap360(to_deg + 180.0);
    } else {
        s.wind_dir_true_deg = read(g_refs.wind_dir);
        s.wind_kt = read(g_refs.wind_speed);
        if (std::isfinite(s.wind_dir_true_deg)) s.wind_dir_true_deg = wrap360(s.wind_dir_true_deg);
    }

    s.acf.vso_kt = read(g_refs.vso, 0.0);
    s.acf.vs_kt = read(g_refs.vs_clean, 0.0);
    s.acf.mtow_kg = read(g_refs.mtow, 0.0);
    s.acf.empty_kg = read(g_refs.empty, 0.0);
    s.acf.engines = static_cast<int>(read(g_refs.engines, 0.0));
    s.acf.engine_type = static_cast<int>(read(g_refs.engine_type, -1.0));
    s.acf.max_thrust_n = read(g_refs.tmax, 0.0);
    s.acf.max_power_w = read(g_refs.pmax, 0.0);

    track_flight(s);
    load_step(s);
    fms_route_update(s.sim_time_s);
    s.fms_left_nm = fms_route_left_nm(s.latitude_deg, s.longitude_deg);

    std::lock_guard<std::mutex> lock(g_mutex);
    g_latest = std::move(s);
}

SimSnapshot sim_data_latest() {
    std::lock_guard<std::mutex> lock(g_mutex);
    return g_latest;
}

void json_append_string(std::string &out, const std::string &s) {
    out += '"';
    for (char c : s) {
        if (c == '"' || c == '\\') {
            out += '\\';
            out += c;
        } else if (static_cast<unsigned char>(c) < 0x20) {
            char esc[8];
            std::snprintf(esc, sizeof(esc), "\\u%04x", c);
            out += esc;
        } else {
            out += c;
        }
    }
    out += '"';
}

void json_append_number(std::string &out, double v, int decimals) {
    if (!std::isfinite(v)) {
        out += "null";
        return;
    }
    char buf[64];
    std::snprintf(buf, sizeof(buf), "%.*f", decimals, v);
    out += buf;
}

std::string to_json(const SimSnapshot &s) {
    std::string out;
    out.reserve(640);
    auto num = [&out](const char *key, double v, int decimals) {
        out += ",\"";
        out += key;
        out += "\":";
        json_append_number(out, v, decimals);
    };
    out += "{\"type\":\"state\",\"valid\":";
    out += s.valid ? "true" : "false";
    out += ",\"version\":\"" EFB_VERSION "\",\"aircraft\":";
    json_append_string(out, s.aircraft_icao);
    num("simTime", s.sim_time_s, 2);
    num("lat", s.latitude_deg, 6);
    num("lon", s.longitude_deg, 6);
    num("elevFt", s.elevation_ft, 0);
    num("altFt", s.altitude_ft, 0);
    num("baroHpa", s.baro_setting_hpa, 1);
    num("iasKt", s.ias_kt, 1);
    num("gsKt", s.gs_kt, 1);
    num("hdgMag", s.heading_mag_deg, 1);
    num("hdgTrue", s.heading_true_deg, 1);
    num("vsFpm", s.vs_fpm, 0);
    num("weightKg", s.weight_kg, 1);  // decimals: tablets subtract these to get the OEW
    num("fuelKg", s.fuel_kg, 2);  // decimals: tablets measure the burn from it
    num("payloadKg", s.payload_kg, 1);
    num("ownPayloadKg", s.own_payload_kg, 1);
    num("keptPayloadKg", s.kept_payload_kg, 1);
    num("keptFuelKg", s.kept_fuel_kg, 1);
    num("cgMac", s.cg_mac_pct, 1);
    out += ",\"onGround\":";
    out += s.on_ground ? "true" : "false";
    num("flownNm", s.flown_nm, 1);
    num("takeoffFuelKg", s.takeoff_fuel_kg, 0);
    num("oatC", s.oat_c, 1);
    num("qnhHpa", s.qnh_hpa, 1);
    num("windDirTrue", s.wind_dir_true_deg, 0);
    num("windKt", s.wind_kt, 1);
    out += ",\"acf\":{\"vso\":";
    json_append_number(out, s.acf.vso_kt, 1);
    num("vs", s.acf.vs_kt, 1);
    num("mtowKg", s.acf.mtow_kg, 0);
    num("emptyKg", s.acf.empty_kg, 0);
    num("engines", s.acf.engines, 0);
    num("engineType", s.acf.engine_type, 0);
    num("maxThrust", s.acf.max_thrust_n, 0);
    num("maxPower", s.acf.max_power_w, 0);
    out += "}}";
    return out;
}

}  // namespace efb
