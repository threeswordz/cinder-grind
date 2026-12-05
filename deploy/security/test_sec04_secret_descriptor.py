import os
import tempfile
import unittest
from pathlib import Path
from sec04_secret_descriptor import inspect


class DescriptorTests(unittest.TestCase):
    def setUp(self):
        home = '/root' if os.getuid() == 0 else str(Path.home())
        self.temp = tempfile.TemporaryDirectory(dir=home)
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.parent = self.root / 'secure'
        self.parent.mkdir(mode=0o700)
        self.file = self.parent / 'fixture'
        self.file.write_text('SYNTHETIC_SECRET')
        self.file.chmod(0o600)

    def test_valid(self):
        for mode in (0o400, 0o600):
            self.file.chmod(mode)
            result = inspect(str(self.file))
            self.assertEqual(result['status'], 'DESCRIPTOR_METADATA_PASS')
            self.assertTrue(result['descriptorPinned'])
            self.assertFalse(result['contentsRead'])
            self.assertFalse(result['effectiveAclVerified'])
            self.assertFalse(result['productionAuthorized'])

    def test_modes(self):
        for mode in (0o640, 0o644, 0o700, 0o4600):
            self.file.chmod(mode)
            self.assertIn('UNTRUSTED_FILE_DESCRIPTOR', inspect(str(self.file))['gaps'])

    def test_parent_writable(self):
        self.parent.chmod(0o770)
        self.assertIn('UNTRUSTED_DIRECTORY_DESCRIPTOR', inspect(str(self.file))['gaps'])

    def test_links(self):
        alias = self.root / 'alias'
        alias.symlink_to(self.parent, target_is_directory=True)
        self.assertEqual(inspect(str(alias / 'fixture'))['status'], 'DESCRIPTOR_HOLD')
        leaf = self.parent / 'leaf'
        leaf.symlink_to(self.file)
        self.assertEqual(inspect(str(leaf))['status'], 'DESCRIPTOR_HOLD')
        os.link(self.file, self.parent / 'hardlink')
        self.assertIn('UNTRUSTED_FILE_DESCRIPTOR', inspect(str(self.file))['gaps'])

    def test_fifo_and_directory(self):
        fifo = self.parent / 'fifo'
        os.mkfifo(fifo, 0o600)
        for path in (fifo, self.parent):
            self.assertEqual(inspect(str(path))['status'], 'DESCRIPTOR_HOLD')

    def test_invalid_paths_and_owner(self):
        for path in ('relative', '/', str(self.parent) + '/../secure/fixture',
                     str(self.parent / 'missing')):
            self.assertEqual(inspect(path)['status'], 'DESCRIPTOR_HOLD')
        self.assertEqual(inspect(str(self.file), os.getuid()+1)['status'], 'DESCRIPTOR_HOLD')

    def test_descriptor_cleanup(self):
        if not Path('/proc/self/fd').exists():
            self.skipTest('Linux descriptor count only')
        before = len(list(Path('/proc/self/fd').iterdir()))
        for _ in range(30):
            inspect(str(self.file))
            inspect(str(self.parent / 'missing'))
        self.assertEqual(len(list(Path('/proc/self/fd').iterdir())), before)


if __name__ == '__main__':
    unittest.main()
