import requests

from .settings import PARTNER_TOKEN, PARTNER_URL

RETRIES = 3


def _session() -> requests.Session:
    s = requests.Session()
    s.headers["Authorization"] = f"Bearer {PARTNER_TOKEN}"
    return s


def create_contact(contact: dict) -> str:
    r = _session().post(f"{PARTNER_URL}/contacts", json=contact)
    r.raise_for_status()
    return r.json()["id"]


def update_contact(contact_id: str, contact: dict) -> None:
    r = _session().post(f"{PARTNER_URL}/contacts/{contact_id}", json=contact)
    r.raise_for_status()
