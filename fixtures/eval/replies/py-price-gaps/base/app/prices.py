"""Price history checks."""


def is_sorted(prices: list[float]) -> bool:
    return all(prices[i] <= prices[i + 1] for i in range(len(prices) - 1))
