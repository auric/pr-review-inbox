#include "uploader.h"

#include <cstdio>

namespace {

std::string baseName(const std::string& path) {
  const auto slash = path.find_last_of("/\\");
  return slash == std::string::npos ? path : path.substr(slash + 1);
}

}  // namespace

void Uploader::upload(const std::string& path) {
  send(baseName(path), path);
}

void Uploader::send(const std::string& name, const std::string& path) {
  std::printf("upload %s from %s\n", name.c_str(), path.c_str());
}
