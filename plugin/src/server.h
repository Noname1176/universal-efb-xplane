#pragma once

#include <string>

namespace efb {

// Starts the HTTP + WebSocket server on a background thread.
//   GET  /            -> files from web_root (the EFB app)
//   GET  /api/state   -> latest simulator snapshot as JSON
//   GET  /api/airport -> airport and runways (?icao=XXXX, or the nearest)
//   GET  /api/flights -> recorded flights of ?aircraft=E195
//   GET  /api/flight  -> one of them (?name=...) as CSV
//   WS   /ws          -> the same snapshot pushed ~10 times per second
bool server_start(const std::string &web_root, int port);
void server_stop();

// Best guess of this PC's address on the local network, e.g. "192.168.1.20".
std::string local_ip_address();

}  // namespace efb
