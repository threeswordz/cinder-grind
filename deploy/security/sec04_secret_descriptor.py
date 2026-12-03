"""POSIX descriptor-pinned custody preflight. No secret bytes are read."""
import os
import stat
from contextlib import ExitStack


def inspect(path, uid=None):
    uid = os.getuid() if uid is None else uid
    result = dict(status='DESCRIPTOR_HOLD', gaps=[], contentsRead=False,
                  descriptorPinned=False, effectiveAclVerified=False,
                  productionAuthorized=False)
    def hold(code):
        result['gaps'].append(code)
        return result
    if (not isinstance(path, str) or not path.startswith('/') or path == '/'
            or os.path.normpath(path) != path or path.startswith('//')
            or '\x00' in path or type(uid) is not int or uid < 0):
        return hold('CANONICAL_PATH_OR_OWNER_REQUIRED')
    if os.open not in os.supports_dir_fd or not all(hasattr(os, x) for x in
            ('O_DIRECTORY', 'O_NOFOLLOW', 'O_NONBLOCK', 'O_CLOEXEC')):
        return hold('DESCRIPTOR_WALK_UNSUPPORTED')
    parts = path[1:].split('/')
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC
    with ExitStack() as stack:
        def open_fd(name, options, parent=None):
            fd = os.open(name, options, dir_fd=parent)
            stack.callback(os.close, fd)
            return fd
        try:
            fd = open_fd('/', flags | os.O_DIRECTORY)
            for part in [''] + parts[:-1]:
                if part:
                    fd = open_fd(part, flags | os.O_DIRECTORY, fd)
                info = os.fstat(fd)
                if (not stat.S_ISDIR(info.st_mode) or info.st_uid not in (0, uid)
                        or info.st_mode & 0o022):
                    return hold('UNTRUSTED_DIRECTORY_DESCRIPTOR')
            # O_NONBLOCK avoids hanging on an unexpected named pipe.
            file_fd = open_fd(parts[-1], flags | os.O_NONBLOCK, fd)
            info = os.fstat(file_fd)
            if (not stat.S_ISREG(info.st_mode) or info.st_uid != uid
                    or stat.S_IMODE(info.st_mode) not in (0o400, 0o600)
                    or info.st_nlink != 1):
                return hold('UNTRUSTED_FILE_DESCRIPTOR')
            # Only the opened inode is attested. No claim about future opens.
            result.update(status='DESCRIPTOR_METADATA_PASS', descriptorPinned=True)
            return result
        except (OSError, ValueError):
            return hold('DESCRIPTOR_OPEN_FAILED')
