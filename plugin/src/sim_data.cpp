#include "sim_data.h"

#include <cstdio>
#include <cstring>
#include <mutex>

#include "XPLMDataAccess.h"

namespace efb {
namespace {

constexpr double kMpsToKt = 1.943844;

struct Refs {
    XPLMDataRef sim_time = nullptr;
    XPLMDataRef icao = nullptr;
    XPLMDataRef lat = nullptr;
    XPLMDataRef lon = nullptr;
    XPLMDataRef alt_ind = nullptr;
    XPLMDataRef ias = nullptr;
    XPLMDataRef gs = nullptr;
    XPLMDataRef hdg_mag = nullptr;
    XPLMDataRef vs = nullptr;
    XPLMDataRef weight = nullptr;
    XPLMDataRef on_ground = nullptr;
};

Refs g_refs;
std::mutex g_mutex;
SimSnapshot g_latest;

float get_f(XPLMDataRef r) { return r ? XPLMGetDataf(r) : 0.0f; }
double get_d(XPLMDataRef r) { return r ? XPLMGetDatad(r) : 0.0; }
int get_i(XPLMDataRef r) { return r ? XPLMGetDatai(r) : 0; }

std::string get_string(XPLMDataRef r) {
    if (!r) return {};
    char buf[64] = {};
    int n = XPLMGetDatab(r, buf, 0, sizeof(buf) - 1);
    if (n < 0) n = 0;
    return std::string(buf, strnlen(buf, static_cast<size_t>(n)));
}

void append_escaped(std::string &out, const std::string &s) {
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

}  // namespace

void sim_data_init() {
    g_refs.sim_time = XPLMFindDataRef("sim/time/total_running_time_sec");
    g_refs.icao = XPLMFindDataRef("sim/aircraft/view/acf_ICAO");
    g_refs.lat = XPLMFindDataRef("sim/flightmodel/position/latitude");
    g_refs.lon = XPLMFindDataRef("sim/flightmodel/position/longitude");
    g_refs.alt_ind = XPLMFindDataRef("sim/cockpit2/gauges/indicators/altitude_ft_pilot");
    g_refs.ias = XPLMFindDataRef("sim/flightmodel/position/indicated_airspeed");
    g_refs.gs = XPLMFindDataRef("sim/flightmodel/position/groundspeed");
    g_refs.hdg_mag = XPLMFindDataRef("sim/flightmodel/position/mag_psi");
    g_refs.vs = XPLMFindDataRef("sim/flightmodel/position/vh_ind_fpm");
    g_refs.weight = XPLMFindDataRef("sim/flightmodel/weight/m_total");
    g_refs.on_ground = XPLMFindDataRef("sim/flightmodel/failures/onground_any");
}

void sim_data_update() {
    SimSnapshot s;
    s.valid = true;
    s.sim_time_s = get_f(g_refs.sim_time);
    s.aircraft_icao = get_string(g_refs.icao);
    s.latitude_deg = get_d(g_refs.lat);
    s.longitude_deg = get_d(g_refs.lon);
    s.altitude_ft = get_f(g_refs.alt_ind);
    s.ias_kt = get_f(g_refs.ias);
    s.gs_kt = get_f(g_refs.gs) * kMpsToKt;
    s.heading_mag_deg = get_f(g_refs.hdg_mag);
    s.vs_fpm = get_f(g_refs.vs);
    s.weight_kg = get_f(g_refs.weight);
    s.on_ground = get_i(g_refs.on_ground) != 0;

    std::lock_guard<std::mutex> lock(g_mutex);
    g_latest = std::move(s);
}

SimSnapshot sim_data_latest() {
    std::lock_guard<std::mutex> lock(g_mutex);
    return g_latest;
}

std::string to_json(const SimSnapshot &s) {
    char num[512];
    std::snprintf(num, sizeof(num),
                  "\"simTime\":%.2f,\"lat\":%.6f,\"lon\":%.6f,\"altFt\":%.0f,"
                  "\"iasKt\":%.1f,\"gsKt\":%.1f,\"hdgMag\":%.1f,\"vsFpm\":%.0f,"
                  "\"weightKg\":%.0f,\"onGround\":%s",
                  s.sim_time_s, s.latitude_deg, s.longitude_deg, s.altitude_ft,
                  s.ias_kt, s.gs_kt, s.heading_mag_deg, s.vs_fpm, s.weight_kg,
                  s.on_ground ? "true" : "false");
    std::string out = "{\"type\":\"state\",\"valid\":";
    out += s.valid ? "true" : "false";
    out += ",\"aircraft\":";
    append_escaped(out, s.aircraft_icao);
    out += ',';
    out += num;
    out += '}';
    return out;
}

}  // namespace efb
