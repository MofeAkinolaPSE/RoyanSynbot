"""Per-invocation metadata shared by every stage of pipeline.py."""
from __future__ import annotations

import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Optional


@dataclass
class RunContext:
    source: str
    mode: str = "full"
    dry_run: bool = False
    source_path: Optional[str] = None
    run_id: str = field(default_factory=lambda: (
        datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S") + "_" + uuid.uuid4().hex[:8]
    ))
    started_at: datetime = field(default_factory=lambda: datetime.now(timezone.utc))
