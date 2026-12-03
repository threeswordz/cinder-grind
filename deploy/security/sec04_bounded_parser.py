"""Bound secret-bearing child output before accumulation; Linux/POSIX only."""
import os
import selectors
import signal
import subprocess
import time


class ParserHold(Exception):
    pass


def run_bounded_parser(argv, fd, *, limit=131072, timeout=5):
    if type(limit) is not int or not 0 < limit <= 131072 or not 0 < timeout <= 5:
        raise ParserHold('PARSER_LIMIT_HOLD')
    proc = None
    success = False
    output = bytearray()
    deadline = time.monotonic() + timeout
    try:
        proc = subprocess.Popen(argv, pass_fds=(fd,), stdin=subprocess.DEVNULL,
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                env={'PATH': os.defpath + ':/usr/local/bin'}, start_new_session=True)
        with selectors.DefaultSelector() as poll:
            poll.register(proc.stdout, selectors.EVENT_READ, 'stdout')
            poll.register(proc.stderr, selectors.EVENT_READ, 'stderr')
            while poll.get_map():
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise ParserHold('PARSER_TIMEOUT_HOLD')
                for key, _ in poll.select(remaining):
                    chunk = os.read(key.fd, min(4096, limit + 1 - len(output)))
                    if not chunk:
                        poll.unregister(key.fileobj)
                    elif key.data == 'stderr':
                        raise ParserHold('PARSER_STDERR_HOLD')
                    elif len(output) + len(chunk) > limit:
                        raise ParserHold('PARSER_OUTPUT_HOLD')
                    else:
                        output.extend(chunk)
        remaining = deadline - time.monotonic()
        if remaining <= 0 or proc.wait(timeout=remaining) != 0:
            raise ParserHold('PARSER_EXIT_HOLD')
        success = True
        return bytes(output)
    except (OSError, subprocess.SubprocessError):
        raise ParserHold('PARSER_PROCESS_HOLD') from None
    finally:
        # A failed parser may have forked a child holding the output pipes.
        # Terminate only the newly created process group, never another process.
        if proc is not None:
            if not success:
                try:
                    os.killpg(proc.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                proc.wait()
            proc.stdout.close()
            proc.stderr.close()
        output[:] = b'\0' * len(output)
