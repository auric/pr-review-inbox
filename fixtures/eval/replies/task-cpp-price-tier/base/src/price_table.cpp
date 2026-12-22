#include "price_table.h"

#include <cstddef>
#include <stdexcept>
#include <utility>

void PriceTable::add(const std::string& article, std::vector<PriceTier> tiers) {
  if (tiers.empty()) throw std::invalid_argument("no tiers: " + article);
  for (std::size_t i = 0; i < tiers.size(); ++i) {
    if (tiers[i].minQuantity < 1 || tiers[i].unitCents <= 0) throw std::invalid_argument("bad tier: " + article);
    if (i > 0 && tiers[i - 1].minQuantity >= tiers[i].minQuantity) throw std::invalid_argument("tier order: " + article);
  }
  tiers_[article] = std::move(tiers);
}

const std::vector<PriceTier>& PriceTable::tiers(const std::string& article) const { return tiers_.at(article); }
