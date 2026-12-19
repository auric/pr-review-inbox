from .partner import create_contact, update_contact


def sync_contact(local: dict) -> str:
    payload = {"name": local["name"], "email": local["email"]}
    if local.get("partner_id"):
        update_contact(local["partner_id"], payload)
        return local["partner_id"]
    return create_contact(payload)
