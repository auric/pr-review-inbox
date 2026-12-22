"""Sales figures of the monthly report."""
from collections import defaultdict
from collections.abc import Iterable

from app.models import Order


def totals(orders: Iterable[Order]) -> dict[int, int]:
    """The sum of the orders in cents, by customer id."""
    out: dict[int, int] = defaultdict(int)
    for order in orders:
        out[order.customer_id] += order.cents
    return dict(out)
