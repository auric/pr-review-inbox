#pragma once

#include <cstdint>
#include <vector>

// A byte link to the line controller. send() hands one frame to the transport.
class Link {
 public:
  virtual ~Link() = default;
  virtual void send(const std::vector<uint8_t>& frame) = 0;
};
