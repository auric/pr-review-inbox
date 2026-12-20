"""User queries for the admin pages."""
import sqlite3


def get_user(conn: sqlite3.Connection, user_id: int) -> tuple | None:
    cur = conn.execute("SELECT id, name, email FROM users WHERE id = ?", (user_id,))
    return cur.fetchone()


def list_users(conn: sqlite3.Connection, limit: int = 50) -> list[tuple]:
    cur = conn.execute("SELECT id, name, email FROM users ORDER BY name LIMIT ?", (limit,))
    return cur.fetchall()
