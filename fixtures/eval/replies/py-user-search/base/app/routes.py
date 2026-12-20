"""HTTP routes of the admin pages."""
from flask import Flask

from app.db import connect
from app.users import get_user, list_users

app = Flask(__name__)


@app.get("/admin/users")
def users_page():
    return {"users": list_users(connect())}


@app.get("/admin/users/<int:user_id>")
def user_page(user_id: int):
    return {"user": get_user(connect(), user_id)}
