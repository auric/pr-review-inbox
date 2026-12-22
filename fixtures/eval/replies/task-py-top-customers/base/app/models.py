"""Rows that the report reads."""
from dataclasses import dataclass
from datetime import date


@dataclass(frozen=True)
class Customer:
    id: int
    name: str
    since: date


@dataclass(frozen=True)
class Order:
    customer_id: int
    cents: int
