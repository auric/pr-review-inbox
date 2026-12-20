#pragma once

#include <atomic>
#include <cstdint>

// The receive thread calls the on* functions. The status page reads the counts from its own thread.
class PacketStats {
 public:
  void onReceived() { received_.fetch_add(1, std::memory_order_relaxed); }
  std::uint64_t received() const { return received_.load(std::memory_order_relaxed); }

 private:
  std::atomic<std::uint64_t> received_{0};
};
