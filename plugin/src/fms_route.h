#pragma once

#include <string>
#include <vector>

namespace efb {

// The route in X-Plane's own FMS. Aircraft with a private FMS may leave it empty.
struct RouteLeg {
    std::string id;
    double latitude_deg = 0.0;
    double longitude_deg = 0.0;
    bool has_position = false;  // false for vectors and discontinuities
};
struct FmsRoute {
    int next = -1;  // leg the aircraft is flying to
    std::vector<RouteLeg> legs;
};

// Reads the route again every few seconds. Main thread only.
void fms_route_update(double sim_time_s);

// Miles left along the route, to its last leg. NaN without a route.
double fms_route_left_nm(double latitude_deg, double longitude_deg);

// Safe to call from any thread.
FmsRoute fms_route_latest();
std::string to_json(const FmsRoute &r);

}  // namespace efb
