#pragma once

#include <string>
#include <vector>

struct Job {
  int id;
  std::string command;
  int attempts = 0;
  bool failed = false;
};

class JobQueue {
 public:
  void add(Job job);
  const std::vector<Job>& jobs() const { return jobs_; }

 private:
  std::vector<Job> jobs_;
};
