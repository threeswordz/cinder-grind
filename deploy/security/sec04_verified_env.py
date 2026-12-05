"""Held environment-loader bridge. Returns frames only to a trusted caller."""
import os
import re
from pathlib import Path
from sec04_secret_descriptor import CustodyHold
from sec04_sealed_snapshot import MAX_INPUT, sealed_secret_snapshot
from sec04_bounded_parser import ParserHold, run_bounded_parser

LOADER = Path(__file__).resolve().parents[1] / 'production' / 'load-env.mjs'


def load_verified_env(path, node_executable):
    if not isinstance(node_executable, str) or not os.path.isabs(node_executable):
        raise CustodyHold('NODE_EXECUTABLE_HOLD')
    with sealed_secret_snapshot(path) as fd:
        try:
            output = run_bounded_parser([node_executable, str(LOADER), '/dev/fd/' + str(fd)],
                                        fd, limit=MAX_INPUT * 2)
        except ParserHold:
            raise CustodyHold('ENV_PARSER_HOLD') from None
        frames = output.split(b'\0')
        if not output or frames[-1] != b'' or len(frames) % 2 != 1:
            raise CustodyHold('ENV_FRAME_HOLD')
        keys = frames[:-1:2]
        if len(set(keys)) != len(keys) or not all(re.fullmatch(rb'[A-Z][A-Z0-9_]*', k) for k in keys):
            raise CustodyHold('ENV_FRAME_HOLD')
        return output
