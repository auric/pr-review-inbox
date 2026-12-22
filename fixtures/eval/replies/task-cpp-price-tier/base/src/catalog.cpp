#include "catalog.h"

void addStandardArticles(PriceTable& table) {
  table.add("bolt-m6", {{1, 9}, {100, 7}, {1000, 5}});
  table.add("bolt-m8", {{1, 12}, {100, 9}, {1000, 7}});
  table.add("nut-m8", {{1, 4}, {200, 3}});
  table.add("washer-m8", {{1, 3}, {500, 2}});
  table.add("anchor-kit", {{1, 890}, {10, 845}});
  table.add("cable-tie", {{1, 6}, {50, 5}, {500, 4}});
  table.add("pallet-cover", {{20, 410}, {200, 375}});
  table.add("shelf-bracket", {{1, 520}, {25, 480}});
  table.add("drill-bit-5", {{1, 310}, {10, 280}, {50, 255}});
  table.add("wall-plug", {{1, 8}, {100, 6}});
  table.add("hinge-60", {{1, 145}, {20, 130}, {200, 118}});
  table.add("work-gloves", {{1, 650}, {12, 590}});
}
