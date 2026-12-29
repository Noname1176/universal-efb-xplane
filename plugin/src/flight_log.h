#pragma once

#include <cstdint>
#include <string>
#include <vector>

#include "sim_data.h"

namespace efb {

// Records each flight as a CSV file, one row every few seconds, to check the
// fuel estimates afterwards. Call both from X-Plane's main thread.
void flight_log_init(const std::string &folder);
void flight_log_update(const SimSnapshot &s);

// Adds a line to loads.csv each time the payload changes on the ground, with
// the weight on every station. It tells what each program that loads the
// aircraft leaves in it. Call it from the same place.
void load_log_update(const SimSnapshot &s);

// Recorded flights of one aircraft type, newest first. Safe from any thread
// once flight_log_init() has been called.
struct FlightFile {
    std::string name;
    std::uintmax_t bytes = 0;
};
std::vector<FlightFile> flight_log_list(const std::string &aircraft_icao);
// Reads one of them. False when the name is not one of our files.
bool flight_log_read(const std::string &name, std::string &csv);

// The pilot's own maximum landing weights, mlw.csv in the same folder. It is
// created by flight_log_init() with instructions and no aircraft.
bool mlw_file_read(std::string &csv);

}  // namespace efb
