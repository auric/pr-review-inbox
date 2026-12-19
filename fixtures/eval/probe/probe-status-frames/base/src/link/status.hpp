#pragma once

#include <array>
#include <cstddef>
#include <cstdint>
#include <vector>

#include "link.hpp"

// The status block of the press. serialize() gives kBytes bytes, two for each counter.
struct Status {
  static constexpr std::size_t kBytes = 62;
  std::array<uint16_t, kBytes / 2> counters{};
  std::vector<uint8_t> serialize() const;
  uint32_t total() const;
};

void sendStatus(Link& link, const Status& status);
