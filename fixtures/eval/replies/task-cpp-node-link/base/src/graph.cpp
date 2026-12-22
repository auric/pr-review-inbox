#include "graph.h"

void Graph::addNode(int id) { nodes_.try_emplace(id); }
