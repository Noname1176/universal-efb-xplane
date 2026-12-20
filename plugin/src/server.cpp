#include "server.h"

#include <atomic>
#include <chrono>
#include <limits>
#include <memory>
#include <thread>

#include "apt_db.h"
#include "httplib.h"
#include "sim_data.h"

namespace efb {
namespace {

std::unique_ptr<httplib::Server> g_server;
std::thread g_thread;
std::atomic<bool> g_running{false};

constexpr auto kPushInterval = std::chrono::milliseconds(100);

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

    svr->WebSocket("/ws", [](const httplib::Request &, httplib::ws::WebSocket &ws) {
        // Reads time out every kPushInterval; each timeout is a tick to push
        // the latest state. Messages from the client are ignored for now.
        ws.set_read_timeout(kPushInterval);
        std::string msg;
        while (g_running && ws.is_open()) {
            auto r = ws.read(msg);
            if (r == httplib::ws::Fail) break;
            if (r == httplib::ws::Timeout) {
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
