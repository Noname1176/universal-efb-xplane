#include "fms_route.h"

#include <cmath>
#include <limits>
#include <mutex>

#include "XPLMNavigation.h"
#include "sim_data.h"

namespace efb {
namespace {

constexpr double kReadInterval = 3.0;  // seconds

std::mutex g_mutex;
FmsRoute g_route;

}  // namespace

void fms_route_update(double sim_time_s) {
    static double last_read = -1e9;
    if (sim_time_s - last_read < kReadInterval) return;
    last_read = sim_time_s;

    FmsRoute r;
    const int count = XPLMCountFMSEntries();
    for (int i = 0; i < count; ++i) {
        XPLMNavType type = xplm_Nav_Unknown;
        XPLMNavRef ref = XPLM_NAV_NOT_FOUND;
        char id[512] = {};
        int altitude = 0;
        float lat = 0.0f, lon = 0.0f;
        XPLMGetFMSEntryInfo(i, &type, id, &ref, &altitude, &lat, &lon);
        id[sizeof(id) - 1] = '\0';
        const bool ok = std::isfinite(lat) && std::isfinite(lon) && (std::fabs(lat) > 0.01f || std::fabs(lon) > 0.01f);
        r.legs.push_back({id, ok ? lat : 0.0, ok ? lon : 0.0, ok});
    }
    if (count > 0) r.next = XPLMGetDestinationFMSEntry();

    std::lock_guard<std::mutex> lock(g_mutex);
    g_route = std::move(r);
}

double fms_route_left_nm(double latitude_deg, double longitude_deg) {
    std::lock_guard<std::mutex> lock(g_mutex);
    double left = std::numeric_limits<double>::quiet_NaN();
    for (int i = g_route.next; i >= 0 && i < static_cast<int>(g_route.legs.size()); ++i) {
        const RouteLeg &leg = g_route.legs[i];
        if (!leg.has_position) continue;
        const double step = distance_nm(latitude_deg, longitude_deg, leg.latitude_deg, leg.longitude_deg);
        left = std::isfinite(left) ? left + step : step;
        latitude_deg = leg.latitude_deg;
        longitude_deg = leg.longitude_deg;
    }
    return left;
}

FmsRoute fms_route_latest() {
    std::lock_guard<std::mutex> lock(g_mutex);
    return g_route;
}

std::string to_json(const FmsRoute &r) {
    std::string out = "{\"next\":" + std::to_string(r.next) + ",\"legs\":[";
    for (size_t i = 0; i < r.legs.size(); ++i) {
        const RouteLeg &leg = r.legs[i];
        out += i ? ",{\"id\":" : "{\"id\":";
        json_append_string(out, leg.id);
        const double none = std::numeric_limits<double>::quiet_NaN();
        out += ",\"lat\":";
        json_append_number(out, leg.has_position ? leg.latitude_deg : none, 5);
        out += ",\"lon\":";
        json_append_number(out, leg.has_position ? leg.longitude_deg : none, 5);
        out += '}';
    }
    return out + "]}";
}

}  // namespace efb
