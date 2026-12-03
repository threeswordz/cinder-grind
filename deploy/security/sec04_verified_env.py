"""Held environment-loader bridge. Returns frames only to a trusted caller."""
import os
import re
import subprocess
from pathlib import Path
from sec04_secret_descriptor import CustodyHold, verified_secret_descriptor

LOADER = Path(__file__).resolve().parents[1] / 'production' / 'load-env.mjs'
MAX_INPUT = 64 * 1024


def load_verified_env(path, node_executable):
    if not isinstance(node_executable, str) or not os.path.isabs(node_executable):
        raise CustodyHold('NODE_EXECUTABLE_HOLD')
    with verified_secret_descriptor(path) as fd:
        before = os.fstat(fd)
        if not 0 < before.st_size <= MAX_INPUT:
            raise CustodyHold('ENV_SIZE_HOLD')
        try:
            result = subprocess.run([node_executable, str(LOADER), '/dev/fd/' + str(fd)],
                                    pass_fds=(fd,), capture_output=True, timeout=5,
                                    check=False, env={'PATH': os.defpath + ':/usr/local/bin'})
        except (OSError, subprocess.SubprocessError):
            raise CustodyHold('ENV_PARSER_HOLD') from None
        after = os.fstat(fd)
        if (before.st_size, before.st_mtime_ns, before.st_ctime_ns) != (after.st_size, after.st_mtime_ns, after.st_ctime_ns):
            raise CustodyHold('ENV_CHANGED_DURING_PARSE')
        if result.returncode or result.stderr or len(result.stdout) > MAX_INPUT * 2:
            raise CustodyHold('ENV_PARSER_HOLD')
        frames = result.stdout.split(b'\0')
        if not result.stdout or frames[-1] != b'' or len(frames) % 2 != 1:
            raise CustodyHold('ENV_FRAME_HOLD')
        keys = frames[:-1:2]
        if len(set(keys)) != len(keys) or not all(re.fullmatch(rb'[A-Z][A-Z0-9_]*', k) for k in keys):
            raise CustodyHold('ENV_FRAME_HOLD')
        return result.stdout
