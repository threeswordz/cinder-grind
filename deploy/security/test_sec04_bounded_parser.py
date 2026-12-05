import os
import sys
import unittest
from sec04_bounded_parser import ParserHold, run_bounded_parser


class BoundedParserTests(unittest.TestCase):
    def setUp(self):
        self.fd = os.open('/dev/null', os.O_RDONLY)
        self.addCleanup(os.close, self.fd)

    def run_child(self, code, **kwargs):
        return run_bounded_parser([sys.executable, '-c', code], self.fd, **kwargs)

    def test_success_and_exact_cap(self):
        self.assertTrue(self.run_child("print('1234', end='')", limit=4) == b'1234')

    def test_overflow_kills_unbounded_writer(self):
        with self.assertRaisesRegex(ParserHold, '^PARSER_OUTPUT_HOLD$'):
            self.run_child("import os\nwhile True: os.write(1,b'x'*4096)", limit=4096)

    def test_stderr_never_returned(self):
        with self.assertRaisesRegex(ParserHold, '^PARSER_STDERR_HOLD$'):
            self.run_child("import os; os.write(1,b'CANARY'); os.write(2,b'PRIVATE_CANARY')")

    def test_nonzero_exit_drops_partial_output(self):
        with self.assertRaisesRegex(ParserHold, '^PARSER_EXIT_HOLD$'):
            self.run_child("import os; os.write(1,b'PRIVATE_CANARY'); raise SystemExit(2)")

    def test_stalled_child_deadline(self):
        with self.assertRaises(ParserHold):
            self.run_child('import time; time.sleep(10)', timeout=0.1)

    def test_invalid_limits_never_start_child(self):
        for limit in (0, 131073, True):
            with self.assertRaisesRegex(ParserHold, '^PARSER_LIMIT_HOLD$'):
                self.run_child('raise SystemExit(99)', limit=limit)


if __name__ == '__main__':
    unittest.main()
