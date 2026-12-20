#pragma once

#include <string>
#include <utility>

class Device {
 public:
  Device(std::string vendor, std::string model, int port)
      : vendor_(std::move(vendor)), model_(std::move(model)), port_(port) {}

  std::string label() const { return vendor_ + " " + model_; }
  int port() const { return port_; }

 private:
  std::string vendor_;
  std::string model_;
  int port_;
};
