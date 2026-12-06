"""Linux sealed, bounded, anonymous secret snapshot; no persistent plaintext file."""
import fcntl
import os
from contextlib import contextmanager
from sec04_secret_descriptor import CustodyHold, verified_secret_descriptor

MAX_INPUT = 64 * 1024


def signature(info):
    return (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns,
            info.st_mode, info.st_uid, info.st_nlink)


@contextmanager
def sealed_secret_snapshot(path):
    required = ('F_ADD_SEALS', 'F_GET_SEALS', 'F_SEAL_WRITE', 'F_SEAL_SHRINK', 'F_SEAL_GROW', 'F_SEAL_SEAL')
    if not hasattr(os, 'memfd_create') or not hasattr(os, 'MFD_ALLOW_SEALING') or not all(hasattr(fcntl, k) for k in required):
        raise CustodyHold('SEALED_SNAPSHOT_UNSUPPORTED')
    seals = fcntl.F_SEAL_WRITE | fcntl.F_SEAL_SHRINK | fcntl.F_SEAL_GROW | fcntl.F_SEAL_SEAL
    fd = None
    try:
        with verified_secret_descriptor(path) as source:
            before = os.fstat(source)
            if not 0 < before.st_size <= MAX_INPUT:
                raise CustodyHold('ENV_SIZE_HOLD')
            fd = os.memfd_create('erp-sealed-config', os.MFD_CLOEXEC | os.MFD_ALLOW_SEALING)
            total = 0
            while True:
                chunk = os.read(source, min(4096, MAX_INPUT + 1 - total))
                if not chunk:
                    break
                total += len(chunk)
                if total > MAX_INPUT:
                    raise CustodyHold('ENV_SIZE_HOLD')
                view = memoryview(chunk)
                while view:
                    written = os.write(fd, view)
                    if written <= 0:
                        raise CustodyHold('SNAPSHOT_WRITE_HOLD')
                    view = view[written:]
            if total != before.st_size or signature(os.fstat(source)) != signature(before):
                raise CustodyHold('ENV_CHANGED_DURING_SNAPSHOT')
            fcntl.fcntl(fd, fcntl.F_ADD_SEALS, seals)
            if fcntl.fcntl(fd, fcntl.F_GET_SEALS) & seals != seals:
                raise CustodyHold('SNAPSHOT_SEALS_HOLD')
            os.lseek(fd, 0, os.SEEK_SET)
        yield fd
    except OSError:
        raise CustodyHold('SNAPSHOT_IO_HOLD') from None
    finally:
        if fd is not None:
            os.close(fd)
