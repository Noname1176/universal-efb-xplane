// EFB Universal para X-Plane - plugin entry points.
//
// Reads simulator values on X-Plane's main thread and serves them, the
// airport database and the web app on the local network.

#include <cstring>
#include <filesystem>
#include <string>

#include "XPLMDefs.h"
#include "XPLMPlugin.h"
#include "XPLMProcessing.h"
#include "XPLMUtilities.h"
#include "apt_db.h"
#include "flight_log.h"
#include "server.h"
#include "sim_data.h"

namespace {

constexpr int kPort = 8320;
constexpr float kUpdateInterval = 0.1f;  // seconds

std::string g_xplane_root;  // ends with a separator

void log(const std::string &msg) {
    XPLMDebugString(("[UniversalEFB] " + msg + "\n").c_str());
}

// The plugin lives in .../plugins/UniversalEFB/<platform>/UniversalEFB.xpl
// and the web app in .../plugins/UniversalEFB/web/.
std::string web_root() {
    char path[2048] = {};
    XPLMGetPluginInfo(XPLMGetMyID(), nullptr, path, nullptr, nullptr);
    namespace fs = std::filesystem;
    return (fs::u8path(path).parent_path().parent_path() / "web").u8string();
}

float flight_loop(float, float, int, void *) {
    efb::sim_data_update();
    const efb::SimSnapshot s = efb::sim_data_latest();
    efb::flight_log_update(s);
    efb::load_log_update(s);
    return kUpdateInterval;
}

}  // namespace

PLUGIN_API int XPluginStart(char *name, char *sig, char *desc) {
    std::strcpy(name, "EFB Universal");
    std::strcpy(sig, "org.universal-efb.xplane");
    std::strcpy(desc, "Free, open-source EFB for X-Plane (unofficial).");
    XPLMEnableFeature("XPLM_USE_NATIVE_PATHS", 1);
    efb::sim_data_init();
    char root[2048] = {};
    XPLMGetSystemPath(root);
    g_xplane_root = root;
    efb::flight_log_init(g_xplane_root + "Output/UniversalEFB");
    log(std::string("version ") + EFB_VERSION + " loaded");
    return 1;
}

PLUGIN_API void XPluginStop() { efb::apt_db_stop(); }

PLUGIN_API int XPluginEnable() {
    XPLMRegisterFlightLoopCallback(flight_loop, -1.0f, nullptr);
    efb::apt_db_start(g_xplane_root);  // reads apt.dat in the background

    const std::string root = web_root();
    if (!efb::server_start(root, kPort)) {
        log("could not start the server on port " + std::to_string(kPort) +
            " (is it already in use?) web root: " + root);
        return 1;  // stay enabled; data is still read
    }
    const std::string ip = efb::local_ip_address();
    log("open http://" + (ip.empty() ? std::string("<this-pc-ip>") : ip) + ":" +
        std::to_string(kPort) + " on your tablet (same Wi-Fi)");
    return 1;
}

PLUGIN_API void XPluginDisable() {
    efb::server_stop();
    XPLMUnregisterFlightLoopCallback(flight_loop, nullptr);
    log("stopped");
}

PLUGIN_API void XPluginReceiveMessage(XPLMPluginID, int message, void *param) {
    // param is the aircraft's index; 0 is the user's.
    if (message == XPLM_MSG_PLANE_LOADED && param == nullptr) efb::sim_data_aircraft_loaded();
}
