"""Sales report queries."""
import sqlite3


def sales_report(conn: sqlite3.Connection, since: str) -> list[tuple]:
    cur = conn.execute(
        "SELECT id, customer_name, total_cents, created_at FROM orders WHERE created_at >= ? ORDER BY created_at",
        (since,),
    )
    return cur.fetchall()
