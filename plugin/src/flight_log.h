#pragma once

#include <string>

#include "sim_data.h"

namespace efb {

// Records each flight as a CSV file, one row every few seconds, to check the
// fuel estimates afterwards. Call both from X-Plane's main thread.
void flight_log_init(const std::string &folder);
void flight_log_update(const SimSnapshot &s);

}  // namespace efb
