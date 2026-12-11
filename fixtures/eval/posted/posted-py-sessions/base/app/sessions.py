import time


class SessionStore:
    def __init__(self, ttl_seconds: int) -> None:
        self._ttl = ttl_seconds
        self._items: dict[str, dict] = {}

    def get(self, token: str) -> dict | None:
        return self._items.get(token)
