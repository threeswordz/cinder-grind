import os
import shutil
import tempfile
import unittest
from pathlib import Path
from sec04_secret_descriptor import CustodyHold
from sec04_verified_env import load_verified_env


class BoundedBridgeTests(unittest.TestCase):
    def test_real_parser_on_sealed_synthetic_descriptor(self):
        with tempfile.TemporaryDirectory(dir='/root' if os.getuid() == 0 else str(Path.home())) as tmp:
            path = Path(tmp) / 'fixture.env'
            path.write_text('NODE_ENV=test\nSESSION_TTL_HOURS=8\n')
            path.chmod(0o600)
            node = str(Path(shutil.which('node')).resolve())
            self.assertTrue(load_verified_env(str(path), node) == b'NODE_ENV\0test\0SESSION_TTL_HOURS\x008\0')
            path.write_text('NODE_ENV=test\nUNKNOWN_SYNTHETIC_KEY=PRIVATE_CANARY\n')
            with self.assertRaisesRegex(CustodyHold, '^ENV_PARSER_HOLD$'):
                load_verified_env(str(path), node)


if __name__ == '__main__':
    unittest.main()
