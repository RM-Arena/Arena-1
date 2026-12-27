"""Desktop, Python and release metadata use the same stable or beta version."""
import json
from pathlib import Path
import re
import unittest

from rmuc_arena import __version__
from rmuc_arena.strategy_library import version_tuple

ROOT = Path(__file__).resolve().parents[1]


class ReleaseTests(unittest.TestCase):
    def test_beta_version_ordering_matches_stable_compatibility(self):
        self.assertGreater(version_tuple('0.6.1-beta.1'), version_tuple('0.6.0'))
        self.assertLess(version_tuple('0.6.1-beta.1'), version_tuple('0.6.1'))
        self.assertLess(version_tuple('0.6.1-beta.1'), version_tuple('0.6.1-beta.2'))
        self.assertLess(version_tuple('0.6.1-beta.9'), version_tuple('0.6.1-rc.1'))
        for value in ('0.6', '0.6.1-beta', 'latest', None):
            with self.subTest(value=value), self.assertRaises(ValueError):
                version_tuple(value)

    def test_release_metadata_and_changelog_use_the_exact_tag(self):
        package = json.loads((ROOT / 'package.json').read_text(encoding='utf-8'))
        self.assertEqual(package['version'], __version__)
        self.assertRegex(__version__, r'^\d+\.\d+\.\d+(?:-beta\.\d+)?$')
        python_version = __version__.replace('-beta.', 'b')
        project = (ROOT / 'pyproject.toml').read_text(encoding='utf-8')
        self.assertIn(f'version = "{python_version}"', project)
        lock = (ROOT / 'uv.lock').read_text(encoding='utf-8')
        self.assertIn(f'name = "rmuc-arena"\nversion = "{python_version}"', lock)
        tag = f'v{__version__}'
        notes = (ROOT / 'docs/releases' / f'{tag}.md').read_text(encoding='utf-8')
        self.assertRegex(notes, rf'^# Arena-1 {re.escape(tag)}(?=\s|$)')
        if '-beta.' in __version__:
            self.assertIn('Beta', notes)
        else:
            self.assertNotIn('beta', notes.splitlines()[0].lower())
        # A beta heading also starts with the stable tag. Match a whole token.
        changelog = (ROOT / 'CHANGELOG.md').read_text(encoding='utf-8')
        self.assertRegex(changelog, rf'(?m)^## {re.escape(tag)}(?=\s|$)')
