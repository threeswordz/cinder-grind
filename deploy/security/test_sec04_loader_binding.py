"""Synthetic integration with the existing Node production env parser only."""
import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from sec04_secret_descriptor import CustodyHold, verified_secret_descriptor, inspect

LOADER = Path(__file__).resolve().parents[1] / 'production' / 'load-env.mjs'


def parse_fixture(fd):
    # Fixed parser path; inherited read-only descriptor, not a reopened source path.
    # Never print the returned NUL-delimited values or parser stderr.
    return subprocess.run(['node', str(LOADER), '/dev/fd/' + str(fd)],
                          pass_fds=(fd,), capture_output=True, timeout=5, check=False)


class LoaderBindingTests(unittest.TestCase):
    def setUp(self):
        home = '/root' if os.getuid() == 0 else str(Path.home())
        self.temp = tempfile.TemporaryDirectory(dir=home)
        self.addCleanup(self.temp.cleanup)
        self.file = Path(self.temp.name) / 'synthetic.env'
        self.file.write_text('NODE_ENV=test\nSESSION_TTL_HOURS=8\n')
        self.file.chmod(0o600)

    def test_actual_parser_reads_pinned_descriptor(self):
        with verified_secret_descriptor(str(self.file)) as fd:
            result = parse_fixture(fd)
            self.assertEqual(result.returncode, 0)
            self.assertTrue(result.stdout == b'NODE_ENV\0test\0SESSION_TTL_HOURS\x008\0')
        with self.assertRaises(OSError):
            os.fstat(fd)

    def test_replacement_after_admission_cannot_change_parsed_inode(self):
        with verified_secret_descriptor(str(self.file)) as fd:
            self.file.rename(self.file.with_suffix('.old'))
            self.file.write_text('NODE_ENV=production\n')
            self.file.chmod(0o600)
            result = parse_fixture(fd)
            self.assertEqual(result.returncode, 0)
            self.assertTrue(b'NODE_ENV\0test\0' in result.stdout)
            self.assertFalse(b'production' in result.stdout)

    def test_untrusted_path_rejected_before_parser(self):
        self.file.chmod(0o644)
        with self.assertRaises(CustodyHold):
            with verified_secret_descriptor(str(self.file)):
                self.fail('untrusted file reached consumer')
        self.assertEqual(inspect(str(self.file))['status'], 'DESCRIPTOR_HOLD')

    def test_parser_rejects_unsupported_key_without_export(self):
        self.file.write_text('UNKNOWN_SYNTHETIC_KEY=fixture\n')
        with verified_secret_descriptor(str(self.file)) as fd:
            result = parse_fixture(fd)
            self.assertNotEqual(result.returncode, 0)
            self.assertTrue(result.stdout == b'')

    def test_consumer_failure_closes_descriptor(self):
        with self.assertRaises(RuntimeError):
            with verified_secret_descriptor(str(self.file)) as fd:
                raise RuntimeError('synthetic failure')
        with self.assertRaises(OSError):
            os.fstat(fd)


if __name__ == '__main__':
    unittest.main()
