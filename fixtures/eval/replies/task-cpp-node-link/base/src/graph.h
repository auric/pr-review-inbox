#pragma once
#include <cstddef>
#include <set>
#include <unordered_map>

struct Node {
  std::set<int> peers;
};

class Graph {
 public:
  void addNode(int id);
  std::size_t nodeCount() const { return nodes_.size(); }

 private:
  std::unordered_map<int, Node> nodes_;
};
