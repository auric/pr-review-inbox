#pragma once

#include <string>

#include "task_pool.h"

class Uploader {
 public:
  explicit Uploader(TaskPool& pool) : pool_(pool) {}
  void upload(const std::string& path);

 private:
  void send(const std::string& name, const std::string& path);
  TaskPool& pool_;
};
