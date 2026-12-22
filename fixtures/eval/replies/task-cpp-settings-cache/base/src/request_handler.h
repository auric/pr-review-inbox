#pragma once
#include <filesystem>
#include <string>

class RequestHandler {
 public:
  explicit RequestHandler(std::filesystem::path settingsFile);
  // The value of a setting, or fallback when the file has no such key.
  std::string setting(const std::string& key, const std::string& fallback);

 private:
  std::filesystem::path settingsFile_;
};
