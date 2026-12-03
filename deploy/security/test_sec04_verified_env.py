import os
import shutil
import tempfile
import unittest
from pathlib import Path
from sec04_secret_descriptor import CustodyHold
from sec04_verified_env import load_verified_env, MAX_INPUT

NODE = str(Path(shutil.which('node')).resolve())


class VerifiedEnvTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(dir='/root' if os.getuid() == 0 else str(Path.home()))
        self.addCleanup(self.temp.cleanup)
        self.file = Path(self.temp.name) / 'fixture.env'
        self.file.write_text('NODE_ENV=test\nSESSION_TTL_HOURS=8\n')
        self.file.chmod(0o600)

    def test_actual_parser_frames(self):
        self.assertTrue(load_verified_env(str(self.file), NODE) == b'NODE_ENV\0test\0SESSION_TTL_HOURS\x008\0')

    def test_partial_parser_output_never_returned(self):
        self.file.write_text('DATABASE_URL=SYNTHETIC_CANARY\nUNKNOWN_KEY=bad\n')
        with self.assertRaisesRegex(CustodyHold, '^ENV_PARSER_HOLD$'):
            load_verified_env(str(self.file), NODE)

    def test_empty_oversized_and_untrusted_file(self):
        for data in ('', 'X' * (MAX_INPUT + 1)):
            self.file.write_text(data)
            with self.assertRaisesRegex(CustodyHold, '^ENV_SIZE_HOLD$'):
                load_verified_env(str(self.file), NODE)
        self.file.chmod(0o644)
        with self.assertRaises(CustodyHold):
            load_verified_env(str(self.file), NODE)

    def test_no_shell_interpretation(self):
        self.file.write_text('DATABASE_URL="$(echo SYNTHETIC_CANARY)"\n')
        self.assertTrue(load_verified_env(str(self.file), NODE) == b'DATABASE_URL\0$(echo SYNTHETIC_CANARY)\0')

    def test_inherited_node_options_not_forwarded(self):
        old = os.environ.get('NODE_OPTIONS')
        os.environ['NODE_OPTIONS'] = '--not-a-real-option'
        try:
            self.assertTrue(load_verified_env(str(self.file), NODE).startswith(b'NODE_ENV\0test\0'))
        finally:
            if old is None:
                del os.environ['NODE_OPTIONS']
            else:
                os.environ['NODE_OPTIONS'] = old


if __name__ == '__main__':
    unittest.main()
