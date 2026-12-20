#pragma once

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
    bool on_ground = false;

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

// Safe to call from any thread.
SimSnapshot sim_data_latest();
std::string to_json(const SimSnapshot &s);

// JSON helpers shared with the airport database.
void json_append_string(std::string &out, const std::string &s);
void json_append_number(std::string &out, double v, int decimals);  // NaN -> null

}  // namespace efb
