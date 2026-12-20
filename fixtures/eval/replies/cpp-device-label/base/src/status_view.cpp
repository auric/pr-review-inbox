#include <string>

#include "device.h"

std::string statusLine(const Device& device) {
  return device.label() + " on port " + std::to_string(device.port());
}
