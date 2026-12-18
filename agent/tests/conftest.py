from __future__ import annotations

from collections.abc import Iterator

import pytest

from tests.fake_backend import FakeBackend


@pytest.fixture()
def fake_backend() -> Iterator[FakeBackend]:
    backend = FakeBackend().start()
    try:
        yield backend
    finally:
        backend.close()
