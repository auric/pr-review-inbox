from collections.abc import Callable
from typing import Protocol


class Delivery(Protocol):
    body: bytes

    def ack(self) -> None: ...

    def reject(self, requeue: bool) -> None: ...


class Channel(Protocol):
    def declare(self, queue: str, dead_letter: str | None = None) -> None: ...

    def consume(self, queue: str, handler: Callable[[Delivery], None], auto_ack: bool) -> None: ...

    def wait(self) -> None: ...
