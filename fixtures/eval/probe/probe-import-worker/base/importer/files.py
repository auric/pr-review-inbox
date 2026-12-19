import csv

from .store import insert_rows


class ImportFailed(Exception):
    pass


def import_file(path: str) -> int:
    with open(path, newline="", encoding="utf-8") as f:
        rows = list(csv.DictReader(f))
    if not rows:
        raise ImportFailed(f"{path} has no rows.")
    insert_rows(path, rows)
    return len(rows)
