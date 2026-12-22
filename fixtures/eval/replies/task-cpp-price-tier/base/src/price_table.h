#pragma once
#include <map>
#include <string>
#include <vector>

struct PriceTier {
  int minQuantity;
  long long unitCents;
};

class PriceTable {
 public:
  // Throws std::invalid_argument when the tiers are not valid.
  void add(const std::string& article, std::vector<PriceTier> tiers);
  // Throws std::out_of_range for an unknown article.
  const std::vector<PriceTier>& tiers(const std::string& article) const;

 private:
  std::map<std::string, std::vector<PriceTier>> tiers_;
};
