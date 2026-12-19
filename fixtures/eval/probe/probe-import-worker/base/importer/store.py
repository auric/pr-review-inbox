import sqlite3

DB_PATH = "imports.db"


def insert_rows(path: str, rows: list[dict[str, str]]) -> None:
    # The table has a unique key on (file, line). So a second import of a file adds no row.
    with sqlite3.connect(DB_PATH) as db:
        db.executemany(
            "INSERT OR IGNORE INTO rows (file, line, account, amount) VALUES (?, ?, ?, ?)",
            [(path, i, r["account"], r["amount"]) for i, r in enumerate(rows, 1)],
        )
