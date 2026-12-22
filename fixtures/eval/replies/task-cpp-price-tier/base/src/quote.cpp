#include "quote.h"

#include <stdexcept>

long long quoteTotal(const PriceTable& table, const std::vector<QuoteLine>& lines) {
  long long total = 0;
  for (const QuoteLine& line : lines) {
    if (line.quantity < 1) throw std::invalid_argument("quantity: " + line.article);
    total += table.tiers(line.article).front().unitCents * line.quantity;
  }
  return total;
}
