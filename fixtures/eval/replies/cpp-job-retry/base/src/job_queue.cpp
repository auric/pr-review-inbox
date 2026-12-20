#include "job_queue.h"

#include <utility>

void JobQueue::add(Job job) {
  jobs_.push_back(std::move(job));
}
