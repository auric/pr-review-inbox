#include <cstddef>

#include "packet_stats.h"

// Runs on the receive thread for each packet.
void onPacket(PacketStats& stats, const unsigned char* data, std::size_t size) {
  (void)data;
  (void)size;
  stats.onReceived();
}
