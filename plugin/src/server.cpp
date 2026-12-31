#include "server.h"

#include <atomic>
#include <chrono>
#include <cstdlib>
#include <limits>
#include <map>
#include <memory>
#include <mutex>
#include <thread>
#include <vector>

#include "apt_db.h"
#include "flight_log.h"
#include "fms_route.h"
#include "httplib.h"
#include "sim_data.h"

namespace efb {
namespace {

std::unique_ptr<httplib::Server> g_server;
std::thread g_thread;
std::atomic<bool> g_running{false};

constexpr auto kPushInterval = std::chrono::milliseconds(100);
constexpr size_t kMaxInputsMessage = 16 * 1024;

// What the pilots typed on the dispatch, takeoff and landing pages (load,
// airport, runway, flaps...). Each tablet sends {"type":"inputs","kind":"takeoff",...}
// when it changes something; we keep the last message of each kind and pass
// it on to every tablet, so the captain's and first officer's stay in step.
// The plugin does not need to understand the rest of the message.
struct SharedInput {
    std::string json;
    uint64_t rev = 0;
};
std::mutex g_inputs_mutex;
std::map<std::string, SharedInput> g_inputs;
uint64_t g_inputs_rev = 0;

// Returns the value of "kind" if msg is an inputs message we accept.
std::string inputs_kind(const std::string &msg) {
    if (msg.size() > kMaxInputsMessage) return {};
    if (msg.find("\"type\":\"inputs\"") == std::string::npos) return {};
    for (const char *kind : {"dispatch", "takeoff", "landing"}) {
        if (msg.find(std::string("\"kind\":\"") + kind + "\"") != std::string::npos) return kind;
    }
    return {};
}

void store_inputs(const std::string &kind, const std::string &msg) {
    std::lock_guard<std::mutex> lock(g_inputs_mutex);
    auto &slot = g_inputs[kind];
    slot.json = msg;
    slot.rev = ++g_inputs_rev;
}

// Messages changed after `since`, and the newest revision.
std::vector<std::string> inputs_since(uint64_t since, uint64_t &latest) {
    std::vector<std::string> out;
    std::lock_guard<std::mutex> lock(g_inputs_mutex);
    latest = g_inputs_rev;
    for (const auto &kv : g_inputs) {
        if (kv.second.rev > since) out.push_back(kv.second.json);
    }
    return out;
}

}  // namespace

bool server_start(const std::string &web_root, int port) {
    if (g_server) return true;

    auto svr = std::make_unique<httplib::Server>();

    // no-cache: the browser may keep the files but must check with us (ETag)
    // before using them, so the tablet never mixes old and new versions.
    if (!svr->set_mount_point("/", web_root, {{"Cache-Control", "no-cache"}})) return false;

    svr->Get("/api/state", [](const httplib::Request &, httplib::Response &res) {
        res.set_header("Cache-Control", "no-store");
        res.set_content(to_json(sim_data_latest()), "application/json");
    });

    // Airport and runways: /api/airport?icao=LEMD, or the nearest one to the
    // aircraft without icao. 503 while apt.dat is still being read.
    svr->Get("/api/airport", [](const httplib::Request &req, httplib::Response &res) {
        res.set_header("Cache-Control", "no-store");
        const AptDbState st = apt_db_state();
        if (st != AptDbState::Ready) {
            res.status = 503;
            res.set_content(st == AptDbState::Loading ? "{\"error\":\"loading\"}"
                                                      : "{\"error\":\"no_data\"}",
                            "application/json");
            return;
        }
        Airport a;
        double dist = std::numeric_limits<double>::quiet_NaN();
        bool found;
        if (req.has_param("icao")) {
            found = apt_db_find(req.get_param_value("icao"), a);
        } else {
            const SimSnapshot s = sim_data_latest();
            found = s.valid && apt_db_nearest(s.latitude_deg, s.longitude_deg, a, &dist);
        }
        if (!found) {
            res.status = 404;
            res.set_content("{\"error\":\"not_found\"}", "application/json");
            return;
        }
        res.set_content(to_json(a, dist), "application/json");
    });

    svr->Get("/api/route", [](const httplib::Request &, httplib::Response &res) {
        res.set_header("Cache-Control", "no-store");
        res.set_content(to_json(fms_route_latest()), "application/json");
    });

    // Loads the aircraft: POST /api/load?payloadKg=10500&fuelKg=4880, or
    // ?restore=1 to put back what it had before. The X-EFB header stops other
    // web sites open on the tablet from using it: browsers do not let them add it.
    svr->Post("/api/load", [](const httplib::Request &req, httplib::Response &res) {
        res.set_header("Cache-Control", "no-store");
        if (!req.has_header("X-EFB")) {
            res.status = 403;
            return;
        }
        auto number = [&req](const char *key) {
            const std::string v = req.get_param_value(key);
            char *end = nullptr;
            const double d = std::strtod(v.c_str(), &end);
            return v.empty() || *end ? std::numeric_limits<double>::quiet_NaN() : d;
        };
        const LoadResult r = req.get_param_value("restore") == "1"
                                 ? sim_restore_load()
                                 : sim_load(number("payloadKg"), number("fuelKg"));
        std::string out = "{\"error\":";
        json_append_string(out, r.error);
        out += ",\"limitKg\":";
        json_append_number(out, r.limit_kg, 0);
        out += ",\"payloadKg\":";
        json_append_number(out, r.payload_kg, 0);
        out += ",\"fuelKg\":";
        json_append_number(out, r.fuel_kg, 0);
        out += "}";
        if (!r.error.empty()) res.status = 409;
        res.set_content(out, "application/json");
    });

    // Recorded flights, for the fuel figures the tablet learns from them:
    // /api/flights?aircraft=E195 lists them, /api/flight?name=... returns one.
    svr->Get("/api/flights", [](const httplib::Request &req, httplib::Response &res) {
        res.set_header("Cache-Control", "no-store");
        std::string out = "{\"files\":[";
        for (const auto &f : flight_log_list(req.get_param_value("aircraft"))) {
            if (out.back() != '[') out += ',';
            out += "{\"name\":";
            json_append_string(out, f.name);
            out += ",\"bytes\":" + std::to_string(f.bytes) + "}";
        }
        res.set_content(out + "]}", "application/json");
    });
    svr->Get("/api/flight", [](const httplib::Request &req, httplib::Response &res) {
        res.set_header("Cache-Control", "no-store");
        std::string csv;
        if (flight_log_read(req.get_param_value("name"), csv)) res.set_content(csv, "text/csv");
        else res.status = 404;
    });

    // Maximum landing weights added by the pilot; the official ones are in web/.
    svr->Get("/api/mlw", [](const httplib::Request &, httplib::Response &res) {
        res.set_header("Cache-Control", "no-store");
        std::string csv;
        if (mlw_file_read(csv)) res.set_content(csv, "text/csv");
        else res.status = 404;
    });

    svr->WebSocket("/ws", [](const httplib::Request &, httplib::ws::WebSocket &ws) {
        // Reads wait at most kPushInterval. After each read we push the
        // simulator state if it is due, and any pilot inputs this tablet has
        // not seen yet (all of them right after connecting).
        ws.set_read_timeout(kPushInterval);
        std::string msg;
        uint64_t inputs_seen = 0;
        auto next_push = std::chrono::steady_clock::now();
        while (g_running && ws.is_open()) {
            auto r = ws.read(msg);
            if (r == httplib::ws::Fail) break;
            if (r == httplib::ws::Text) {
                const std::string kind = inputs_kind(msg);
                if (!kind.empty()) store_inputs(kind, msg);
            }
            bool ok = true;
            for (const auto &m : inputs_since(inputs_seen, inputs_seen)) {
                if (!(ok = ws.send(m))) break;
            }
            if (!ok) break;
            const auto now = std::chrono::steady_clock::now();
            if (now >= next_push) {
                next_push = now + kPushInterval;
                if (!ws.send(to_json(sim_data_latest()))) break;
            }
        }
        if (ws.is_open()) ws.close(httplib::ws::CloseStatus::GoingAway);
    });

    if (!svr->bind_to_port("0.0.0.0", port)) return false;

    g_running = true;
    g_server = std::move(svr);
    g_thread = std::thread([] { g_server->listen_after_bind(); });
    return true;
}

void server_stop() {
    if (!g_server) return;
    g_running = false;
    g_server->stop();
    if (g_thread.joinable()) g_thread.join();
    g_server.reset();
}

std::string local_ip_address() {
    // "Connecting" a UDP socket sends nothing, but makes the OS pick the
    // interface it would use to reach the internet; that is our LAN address.
    std::string result;
#ifdef _WIN32
    WSADATA wsa;
    if (WSAStartup(MAKEWORD(2, 2), &wsa) != 0) return result;
#endif
    auto sock = socket(AF_INET, SOCK_DGRAM, 0);
    if (sock != INVALID_SOCKET) {
        sockaddr_in remote{};
        remote.sin_family = AF_INET;
        remote.sin_port = htons(53);
        inet_pton(AF_INET, "8.8.8.8", &remote.sin_addr);
        if (connect(sock, reinterpret_cast<sockaddr *>(&remote), sizeof(remote)) == 0) {
            sockaddr_in local{};
            socklen_t len = sizeof(local);
            if (getsockname(sock, reinterpret_cast<sockaddr *>(&local), &len) == 0) {
                char buf[INET_ADDRSTRLEN] = {};
                if (inet_ntop(AF_INET, &local.sin_addr, buf, sizeof(buf))) result = buf;
            }
        }
#ifdef _WIN32
        closesocket(sock);
#else
        close(sock);
#endif
    }
#ifdef _WIN32
    WSACleanup();
#endif
    return result;
}

}  // namespace efb
