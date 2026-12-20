"""The database of the admin pages."""
import sqlite3


def connect() -> sqlite3.Connection:
    return sqlite3.connect("admin.db")
