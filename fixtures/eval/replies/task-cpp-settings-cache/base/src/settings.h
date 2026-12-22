#pragma once
#include <filesystem>
#include <map>
#include <string>

using Settings = std::map<std::string, std::string>;

// Reads "key=value" lines. Throws std::runtime_error when the file does not open.
Settings readSettings(const std::filesystem::path& file);
