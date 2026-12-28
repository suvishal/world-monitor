import copy
import json
from datetime import datetime, timezone
from pathlib import Path

import pytest

SAMPLES = Path(__file__).parent / "samples"


@pytest.fixture
def now():
    """A fixed clock, shortly after the times in the sample responses."""
    return datetime(2026, 12, 28, 17, 40, tzinfo=timezone.utc)


@pytest.fixture
def samples():
    """Successful responses by source. Each test gets its own copy to change."""
    return copy.deepcopy({
        "air_quality": json.loads((SAMPLES / "air_ok.json").read_text()),
        "weather": json.loads((SAMPLES / "weather_ok.json").read_text()),
    })
