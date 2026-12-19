#pragma once

#include <cstddef>
#include <cstdint>
#include <vector>

constexpr std::size_t kHeaderBytes = 2;
constexpr std::size_t kMaxPayload = 62;
constexpr uint8_t kTypeStatus = 0x10;

// Splits payload into frames. Each frame is a type byte, a length byte, and at most kMaxPayload bytes of payload.
std::vector<std::vector<uint8_t>> encodeFrames(uint8_t type, const std::vector<uint8_t>& payload);
