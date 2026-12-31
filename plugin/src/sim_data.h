#pragma once

#include <array>
#include <string>

namespace efb {

// Aircraft data from Plane Maker. Used by the performance calculator.
struct AircraftInfo {
    double vso_kt = 0.0;          // stall speed, landing configuration
    double vs_kt = 0.0;           // stall speed, clean
    double mtow_kg = 0.0;         // maximum weight
    double empty_kg = 0.0;
    int engines = 0;
    int engine_type = -1;         // acf_en_type of engine 0 (see web/perf.js)
    double max_thrust_n = 0.0;    // per engine, as reported by the sim
    double max_power_w = 0.0;     // per engine, as reported by the sim
};

// One reading of the simulator. Units are the ones shown in the cockpit.
constexpr int kStations = 9;  // payload stations of an X-Plane aircraft

struct SimSnapshot {
    bool valid = false;           // false until the first read
    double sim_time_s = 0.0;      // seconds since X-Plane started
    std::string aircraft_icao;    // e.g. "C172"
    double latitude_deg = 0.0;
    double longitude_deg = 0.0;
    double elevation_ft = 0.0;    // true elevation above mean sea level
    double altitude_ft = 0.0;     // indicated altitude (pilot side)
    double baro_setting_hpa = 0.0;  // pilot altimeter setting
    double ias_kt = 0.0;          // indicated airspeed
    double gs_kt = 0.0;           // ground speed
    double heading_mag_deg = 0.0;
    double heading_true_deg = 0.0;
    double vs_fpm = 0.0;          // vertical speed
    double weight_kg = 0.0;       // total weight (m_total)
    double fuel_kg = 0.0;         // total fuel on board
    double payload_kg = 0.0;      // m_fixed: people, cargo
    double own_payload_kg = 0.0;  // payload this EFB last loaded into this aircraft. NaN when none
    double kept_payload_kg = 0.0;  // what the aircraft had before that, to put it back. NaN when none
    double kept_fuel_kg = 0.0;
    std::array<float, kStations> stations_kg{};  // how the payload is shared out
    double cg_mac_pct = 0.0;      // centre of gravity, % MAC. NaN when unknown
    bool on_ground = false;
    double flaps = 0.0;           // deployed, 0 to 1. NaN when unknown
    double gear = 0.0;            // nose gear deployed, 0 to 1. NaN when unknown

    // Since the last takeoff. NaN on the ground before it, or when the sim was
    // started or moved in flight.
    double flown_nm = 0.0;
    double takeoff_fuel_kg = 0.0;

    double fms_left_nm = 0.0;     // along the route in the FMS. NaN without one

    // Weather at the aircraft. NaN when the sim does not provide it.
    double oat_c = 0.0;
    double qnh_hpa = 0.0;
    double wind_dir_true_deg = 0.0;  // direction the wind blows from
    double wind_kt = 0.0;

    AircraftInfo acf;
};

// Must be called from X-Plane's main thread (plugin callbacks).
void sim_data_init();
void sim_data_update();
void sim_data_aircraft_loaded();  // the user's aircraft was (re)loaded: forgets what the EFB loaded

// Result of loading the aircraft. error is empty when the weights were
// written; payload_kg and fuel_kg are what the sim has a moment later, which
// may differ if the aircraft's own systems changed them back.
struct LoadResult {
    std::string error;  // "not_ready", "not_stopped", "bad_value", "over_mtow",
                        // "over_payload", "over_fuel", "unsupported", "busy", "timeout"
    double limit_kg = 0.0;  // the limit exceeded by the over_* errors
    double payload_kg = 0.0;
    double fuel_kg = 0.0;
};

// Asks the main thread to load the aircraft and waits for the result. Call it
// from any thread except X-Plane's main one.
LoadResult sim_load(double payload_kg, double fuel_kg);

// Same, but puts back the payload and fuel the aircraft had before the EFB
// loaded it, each kilo in the same station and tank. Does nothing if the load
// is already the aircraft's.
LoadResult sim_restore_load();

// Great-circle distance.
double distance_nm(double lat1, double lon1, double lat2, double lon2);

// Safe to call from any thread.
SimSnapshot sim_data_latest();
std::string to_json(const SimSnapshot &s);

// JSON helpers shared with the airport database.
void json_append_string(std::string &out, const std::string &s);
void json_append_number(std::string &out, double v, int decimals);  // NaN -> null

}  // namespace efb
