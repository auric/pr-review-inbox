#pragma once
#include <string>
#include <vector>

#include "price_table.h"

struct QuoteLine {
  std::string article;
  int quantity;
};

// The total of the lines in cents. Throws std::invalid_argument for a quantity below 1.
long long quoteTotal(const PriceTable& table, const std::vector<QuoteLine>& lines);
