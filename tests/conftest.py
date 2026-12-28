import copy
import json
from datetime import datetime, timezone
from pathlib import Path

import pytest

SAMPLES = Path(__file__).parent / "samples"


@pytest.fixture
def now():
    """A fixed clock, shortly after the times in the sample responses."""
    return datetime(2026, 12, 28, 14, 50, tzinfo=timezone.utc)


@pytest.fixture
def samples():
    """Successful responses by kind. Each test gets its own copy to change."""
    return copy.deepcopy({
        "air": json.loads((SAMPLES / "air_ok.json").read_text()),
        "heat": json.loads((SAMPLES / "heat_ok.json").read_text()),
    })
