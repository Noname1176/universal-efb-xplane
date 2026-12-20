#pragma once

#include <string>

namespace efb {

// One reading of the simulator. Units are the ones shown in the cockpit.
struct SimSnapshot {
    bool valid = false;           // false until the first read
    double sim_time_s = 0.0;      // seconds since X-Plane started
    std::string aircraft_icao;    // e.g. "C172"
    double latitude_deg = 0.0;
    double longitude_deg = 0.0;
    double altitude_ft = 0.0;     // indicated altitude (pilot side)
    double ias_kt = 0.0;          // indicated airspeed
    double gs_kt = 0.0;           // ground speed
    double heading_mag_deg = 0.0;
    double vs_fpm = 0.0;          // vertical speed
    double weight_kg = 0.0;       // total weight
    bool on_ground = false;
};

// Must be called from X-Plane's main thread (plugin callbacks).
void sim_data_init();
void sim_data_update();

// Safe to call from any thread.
SimSnapshot sim_data_latest();
std::string to_json(const SimSnapshot &s);

}  // namespace efb
