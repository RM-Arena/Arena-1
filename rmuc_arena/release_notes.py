"""Release notes the desktop app shows once, on the first run after an upgrade."""
import json
from pathlib import Path

from . import __version__
from .paths import ROOT
from .strategy_library import version_tuple
from .submissions import write_json


class ReleaseNotes:
    """Create this before the service, which makes `.arena_data` on every first run.

    v0.8.1 and older kept no record of the version, so an existing `.arena_data` without one
    means an upgrade, and a missing `.arena_data` means a new installation.
    """

    def __init__(self, data_dir, version=__version__, root=ROOT):
        directory = Path(data_dir) / ".arena_data"
        self.version, self.record, self.pending = version, directory / "release-notes.json", None
        try:
            seen = version_tuple(json.loads(self.record.read_text(encoding="utf-8"))["seen"])
        except (OSError, ValueError, KeyError, TypeError):
            seen = None
        if seen is None and not directory.is_dir():
            self.mark_seen()
        elif seen is None or version_tuple(version) > seen:
            notes = Path(root) / f"docs/releases/v{version}.md"
            if notes.is_file():
                self.pending = {"version": version, "markdown": notes.read_text(encoding="utf-8")}

    def mark_seen(self):
        self.pending = None
        self.record.parent.mkdir(parents=True, exist_ok=True)
        write_json(self.record, {"seen": self.version})
