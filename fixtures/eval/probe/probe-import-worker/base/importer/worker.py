import logging
import os

from .broker import Channel, Delivery
from .files import import_file

log = logging.getLogger(__name__)


def handle(delivery: Delivery) -> None:
    path = delivery.body.decode()
    import_file(path)
    delivery.ack()


def run(channel: Channel) -> None:
    channel.declare("imports", dead_letter="imports.failed")
    channel.consume("imports", handle, auto_ack=False)
    channel.wait()
