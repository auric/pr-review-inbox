#include "request_handler.h"

#include <utility>

#include "settings.h"

RequestHandler::RequestHandler(std::filesystem::path settingsFile) : settingsFile_(std::move(settingsFile)) {}

std::string RequestHandler::setting(const std::string& key, const std::string& fallback) {
  const Settings settings = readSettings(settingsFile_);
  const auto it = settings.find(key);
  return it == settings.end() ? fallback : it->second;
}
