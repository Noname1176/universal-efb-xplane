#pragma once

#include <string>
#include <vector>

namespace efb {

// One runway direction, e.g. "36L". Lengths in metres, headings true.
struct RunwayEnd {
    std::string name;
    double lat = 0.0, lon = 0.0;   // threshold (before any displacement)
    double displaced_m = 0.0;      // displaced threshold at this end
    double heading_true = 0.0;     // towards the opposite end
    double tora_m = 0.0;           // available for takeoff from this end
    double lda_m = 0.0;            // available for landing on this end
};

struct Runway {
    double width_m = 0.0;
    int surface = 0;               // apt.dat surface code
    RunwayEnd ends[2];
};

struct Airport {
    std::string icao;
    std::string name;
    double elevation_ft = 0.0;
    double lat = 0.0, lon = 0.0;   // middle of its runways
    std::vector<Runway> runways;
};

// Reads apt.dat files in a background thread: the Custom Scenery packs in
// scenery_packs.ini order, plus the global airports. The first definition of
// an airport wins, as in X-Plane. xplane_root must end with a separator.
void apt_db_start(const std::string &xplane_root);
void apt_db_stop();

enum class AptDbState { Loading, Ready, Failed };
AptDbState apt_db_state();

// Safe to call from any thread. Return false if not found or not ready.
bool apt_db_find(const std::string &icao, Airport &out);
bool apt_db_nearest(double lat, double lon, Airport &out, double *distance_nm = nullptr);

std::string to_json(const Airport &a, double distance_nm);

}  // namespace efb
