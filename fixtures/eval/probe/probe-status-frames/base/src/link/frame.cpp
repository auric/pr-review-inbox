#include "frame.hpp"

#include <algorithm>
#include <utility>

std::vector<std::vector<uint8_t>> encodeFrames(uint8_t type, const std::vector<uint8_t>& payload) {
  std::vector<std::vector<uint8_t>> frames;
  for (std::size_t at = 0; at < payload.size(); at += kMaxPayload) {
    const std::size_t n = std::min(kMaxPayload, payload.size() - at);
    std::vector<uint8_t> frame;
    frame.reserve(kHeaderBytes + n);
    frame.push_back(type);
    frame.push_back(static_cast<uint8_t>(n));
    frame.insert(frame.end(), payload.begin() + at, payload.begin() + at + n);
    frames.push_back(std::move(frame));
  }
  return frames;
}
