"""HTTP routes of the report pages."""
from flask import Flask, request

from app.db import connect
from app.reports import sales_report

app = Flask(__name__)


@app.get("/reports/sales")
def sales_page():
    return {"rows": sales_report(connect(), request.args["since"])}
