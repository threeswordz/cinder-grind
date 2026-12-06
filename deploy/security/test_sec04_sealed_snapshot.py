import fcntl
import os
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from sec04_secret_descriptor import CustodyHold
from sec04_sealed_snapshot import MAX_INPUT, sealed_secret_snapshot
from sec04_verified_env import load_verified_env

NODE = str(Path(shutil.which('node')).resolve())


class SnapshotTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(dir='/root' if os.getuid() == 0 else str(Path.home()))
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / 'synthetic.env'
        self.path.write_bytes(b'NODE_ENV=test\n')
        self.path.chmod(0o600)

    def test_sealed_inode_rejects_write_and_truncate_and_is_closed(self):
        with sealed_secret_snapshot(str(self.path)) as fd:
            self.assertEqual(os.read(fd, 100), b'NODE_ENV=test\n')
            with self.assertRaises(OSError):
                os.write(fd, b'x')
            with self.assertRaises(OSError):
                os.ftruncate(fd, 0)
            self.assertTrue(fcntl.fcntl(fd, fcntl.F_GET_SEALS) & fcntl.F_SEAL_SEAL)
        with self.assertRaises(OSError):
            os.fstat(fd)

    def test_actual_parser_uses_sealed_snapshot(self):
        self.assertTrue(load_verified_env(str(self.path), NODE) == b'NODE_ENV\0test\0')

    def test_source_mutation_after_snapshot_does_not_change_snapshot(self):
        with sealed_secret_snapshot(str(self.path)) as fd:
            self.path.write_bytes(b'NODE_ENV=production\n')
            self.assertTrue(os.read(fd, 100) == b'NODE_ENV=test\n')

    def test_concurrent_growth_bounded_and_rejected(self):
        read = os.read
        changed = False
        def grow(fd, size):
            nonlocal changed
            if not changed:
                changed = True
                self.path.write_bytes(b'x' * (MAX_INPUT + 1))
            return read(fd, size)
        with patch('sec04_sealed_snapshot.os.read', side_effect=grow):
            with self.assertRaisesRegex(CustodyHold, '^ENV_SIZE_HOLD$'):
                with sealed_secret_snapshot(str(self.path)):
                    self.fail('unbounded source admitted')

    def test_changed_metadata_during_read_fails_closed(self):
        read = os.read
        changed = False
        def alter(fd, size):
            nonlocal changed
            if not changed:
                changed = True
                self.path.write_bytes(b'NODE_ENV=evil\n')
                os.utime(self.path, ns=(1, 1))
            return read(fd, size)
        with patch('sec04_sealed_snapshot.os.read', side_effect=alter):
            with self.assertRaisesRegex(CustodyHold, '^ENV_CHANGED_DURING_SNAPSHOT$'):
                with sealed_secret_snapshot(str(self.path)):
                    self.fail('changed source admitted')

    def test_insecure_source_and_partial_parser_output_denied(self):
        self.path.chmod(0o644)
        with self.assertRaises(CustodyHold):
            load_verified_env(str(self.path), NODE)
        self.path.chmod(0o600)
        self.path.write_bytes(b'NODE_ENV=test\nUNKNOWN_KEY=synthetic\n')
        with self.assertRaisesRegex(CustodyHold, '^ENV_PARSER_HOLD$'):
            load_verified_env(str(self.path), NODE)


if __name__ == '__main__':
    unittest.main()
