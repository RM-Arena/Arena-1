const {test} = require('node:test');
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const {existsSync} = require('node:fs');
const path = require('node:path');
const {prepareMac} = require('./update-mac.cjs');

test('macOS refuses translocated bundles and non-Arena executables before staging', async () => {
  for (const exe of ['/private/var/x/AppTranslocation/y/Arena-1.app/Contents/MacOS/Arena-1',
    '/Applications/Arena-1.app/Contents/MacOS/Other', '/opt/Arena-1']) {
    await assert.rejects(prepareMac({exe}), /可写的应用程序目录/);
  }
});

// Run the exact helper source under the project interpreter, even on Linux
// CI. Only the native OS signature and launch interfaces are mocked.
const python = path.resolve(__dirname, '../.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python3');
function helper(name, source) {
  test(name, {skip:!existsSync(python) || process.platform === 'win32'}, () => {
    const run = spawnSync(python, ['-I', '-B', '-S', '-c', `
import tempfile, sys
from unittest.mock import Mock
from unittest import TestCase
__name__ = 'test'
exec(compile(open(sys.argv[1], encoding="utf8").read(), sys.argv[1], "exec"))
case = TestCase()
tmp = tempfile.TemporaryDirectory()
root = Path(tmp.name)
target = root / "Arena-1.app"
stage = root / ".arena-1-update-test"
stage.mkdir()
candidate = stage / APP
${source}`, path.join(__dirname, 'update-mac.py')], {encoding:'utf8'});
    assert.equal(run.status, 0, run.stderr);
  });
}

helper('macOS extraction blocks invalid digest, traversal, case collisions and escaping links', String.raw`
archive = root / "update.zip"
for bad, link in [("../outside", None), ("Arena-1.app/../outside", None),
                  ("Another.app/image", None), ("Arena-1.app/link", "../outside"),
                  ("Arena-1.app/link", "/tmp/outside"), ("Arena-1.app/a", None)]:
    with zipfile.ZipFile(archive, "w") as z:
        member = zipfile.ZipInfo("Arena-1.app/A")
        member.external_attr = (stat.S_IFREG | 0o755) << 16
        z.writestr(member, b"executable")
        other = zipfile.ZipInfo(bad)
        other.external_attr = ((stat.S_IFLNK if link else stat.S_IFREG) | 0o755) << 16
        z.writestr(other, link or "file")
    with case.assertRaisesRegex(ValueError, "SHA-256"):
        unpack(archive, stage, "a" * 64)
    assert not list(stage.iterdir())
    with case.assertRaises(ValueError):
        unpack(archive, stage, hashlib.sha256(archive.read_bytes()).hexdigest())
    assert not (root / "outside").exists()
    shutil.rmtree(stage)
    stage.mkdir()
`);

helper('macOS rejects wrong versions and signed-to-ad-hoc downgrades', `
old = [1, 2, 'hash1', 'ABCDEFGHIJ', '1.0.0']
new = [1, 3, 'hash2', 'ABCDEFGHIJ', '2.0.0']
unpack = Mock()
verify = Mock()
for bad in [new[:-1] + ['2.0.1'], [*new[:3], 'not set', '2.0.0'], [*new[:3], 'KLMNOPQRST', '2.0.0']]:
    identity = Mock(side_effect=[old, bad])
    with case.assertRaises(ValueError):
        prepare(target, stage, 'file', '2.0.0', 'arm64', 'digest')
identity = Mock(side_effect=[old, new])
prepare(target, stage, 'file', '2.0.0', 'arm64', 'digest')
verify.assert_called_once_with(candidate, 'ABCDEFGHIJ')
`);

helper('macOS performs one atomic swap on confirmation and rolls back early startup failure', `
old = [1, 2, 'hash1', 'not set', '1.0.0']
new = [1, 3, 'hash2', 'not set', '2.0.0']
ticket = json.dumps(['arm64',old,new])
verify = Mock()
notify = Mock()
os.kill = Mock(side_effect=ProcessLookupError)
time.sleep = Mock()
for outcome in ('ready', 'fail', 'slow', 'replaced'):
    stage.mkdir(exist_ok=True)
    target.mkdir(exist_ok=True)
    candidate.mkdir()
    (target / "bundle").write_text('old')
    (candidate / "bundle").write_text('new')
    def identity(folder, _):
        return old if (folder / "bundle").read_text() == 'old' else new
    def exchange(a, b):
        if sys.platform == 'darwin':
            original_swap(a, b)
        else:
            tmp = root / "other"
            a.rename(tmp)
            b.rename(a)
            tmp.rename(b)
    original_swap = swap
    swap = Mock(side_effect=exchange)
    def start(args, **kw):
        assert args[:4] == ['/usr/bin/open', '-n', '-W', target]
        if outcome == 'ready':
            (stage / 'pending').rename(stage / 'ready')
        return Mock(poll=Mock(return_value=None if outcome == 'slow' else 1))
    subprocess.Popen = Mock(side_effect=start)
    if outcome == 'replaced':
        (candidate / "bundle").write_text('old')
        with case.assertRaises(ValueError):
            install(target, stage, ticket, '42', 'nonce', 'normal', '')
        assert not swap.called and not subprocess.Popen.called
        break
    install(target, stage, ticket, '42', 'nonce', 'normal', '')
    assert swap.call_count == (2 if outcome == 'fail' else 1)
    assert (target / 'bundle').read_text() == ('old' if outcome == 'fail' else 'new')
    assert stage.exists() == (outcome == 'slow')
    if outcome == 'slow':
        assert (candidate / 'bundle').read_text() == 'old'
        shutil.rmtree(stage)
    swap = original_swap
`);
