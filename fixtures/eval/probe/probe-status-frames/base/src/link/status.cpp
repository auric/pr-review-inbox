#include "status.hpp"

#include "frame.hpp"

std::vector<uint8_t> Status::serialize() const {
  std::vector<uint8_t> out;
  out.reserve(kBytes);
  for (const uint16_t c : counters) {
    out.push_back(static_cast<uint8_t>(c >> 8));
    out.push_back(static_cast<uint8_t>(c & 0xff));
  }
  return out;
}

uint32_t Status::total() const {
  uint32_t sum = 0;
  for (const uint16_t c : counters) sum += c;
  return sum;
}

void sendStatus(Link& link, const Status& status) {
  for (const auto& frame : encodeFrames(kTypeStatus, status.serialize())) link.send(frame);
}
