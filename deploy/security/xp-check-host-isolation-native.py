#!/usr/bin/env python3
"""Disposable Linux DAC/socket boundary proof; never activates a service or uses real credentials."""
import grp
import os
from pathlib import Path
import pwd
import shutil
import socket
import subprocess
import tempfile

API, SIGNER, OUTSIDER = 65530, 65531, 65532
KEY_ID = '12345678-1234-4234-8234-123456789abc'


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def identity(uid):
    return ['setpriv', '--reuid', str(uid), '--regid', str(uid),
            '--clear-groups', '--no-new-privs']


def write(path, data, uid, gid, mode):
    path.write_bytes(data)
    os.chown(path, uid, gid)
    path.chmod(mode)


def run(uid, code, *args):
    result = subprocess.run(identity(uid) + [shutil.which('python3'), '-c', code, *map(str, args)],
                            capture_output=True, timeout=10, check=True)
    return result.stdout


def main():
    require(os.getuid() == os.geteuid() == 0 and os.uname().sysname == 'Linux', 'root Linux fixture required')
    require(shutil.which('setpriv') and shutil.which('node'), 'setpriv and Node required')
    for uid in (API, SIGNER, OUTSIDER):
        for lookup in (pwd.getpwuid, grp.getgrgid):
            try:
                lookup(uid)
            except KeyError:
                continue
            raise RuntimeError('fixture identity already assigned')
    # Copy only the existing key reader into a root-owned disposable release tree.
    source = Path(__file__).resolve().with_name('xp-check-key-file.mjs')
    with tempfile.TemporaryDirectory(prefix='xp-host-proof-') as directory:
        root = Path(directory)
        root.chmod(0o755)
        release = root / 'release' / 'deploy' / 'security'
        release.mkdir(parents=True)
        helper = release / source.name
        shutil.copyfile(source, helper)
        helper.chmod(0o644)
        keys, documents, credentials = (root / name for name in ('keys', 'documents', 'credentials'))
        for path in (keys, documents, credentials):
            path.mkdir()
        os.chown(keys, SIGNER, SIGNER)
        keys.chmod(0o700)
        os.chown(documents, API, API)
        documents.chmod(0o755)
        credentials.chmod(0o755)
        key = keys / (KEY_ID + '.key')
        signer_db = credentials / 'signer-db'
        api_db = credentials / 'api-db'
        document = documents / 'synthetic-document'
        write(key, os.urandom(32), SIGNER, SIGNER, 0o600)
        write(signer_db, b'synthetic signer credential', 0, SIGNER, 0o440)
        write(api_db, b'synthetic API credential', 0, API, 0o440)
        write(document, b'synthetic evidence', API, API, 0o644)
        denied = '''import os,sys
assert os.getuid() == os.geteuid() == int(sys.argv[1]) and not os.getgroups()
for operation, path in zip(sys.argv[2::2],sys.argv[3::2]):
    try:
        fd=os.open(path,os.O_RDONLY if operation=='read' else os.O_WRONLY)
    except PermissionError:
        continue
    os.close(fd)
    raise AssertionError('unexpected filesystem access')
'''
        run(API, denied, API, 'read', key, 'read', signer_db, 'write', helper)
        run(SIGNER, denied, SIGNER, 'read', api_db, 'write', document, 'write', helper)
        run(OUTSIDER, denied, OUTSIDER, 'read', key, 'read', signer_db, 'read', api_db)
        worker = '''import { readXpCheckKey } from './xp-check-key-file.mjs';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const [keys, documents, keyId, signer, api, credential, document] = process.argv.slice(2);
assert.equal(process.getuid(), Number(signer));
assert.equal(process.geteuid(), Number(signer));
assert.deepEqual(process.getgroups().filter(g => g !== Number(signer)), []);
const key = await readXpCheckKey({directory:keys,documentsRoot:documents,keyId,signerUid:Number(signer),apiUid:Number(api)});
assert.equal(key.length,32); key.fill(0);
assert.equal(readFileSync(credential,'utf8'),'synthetic signer credential');
assert.equal(readFileSync(document,'utf8'),'synthetic evidence');
assert.equal(readFileSync(0,'utf8'),'synthetic request');
process.stdout.write('SYNTHETIC_CHECK_SOCKET_OK\\n');
'''
        worker_file = release / 'synthetic-worker.mjs'
        worker_file.write_text(worker)
        worker_file.chmod(0o644)
        sock_path = root / 'check.sock'
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as server:
            server.bind(str(sock_path))
            os.chown(sock_path, 0, API)
            sock_path.chmod(0o660)
            server.listen(1)
            server.settimeout(10)
            run(OUTSIDER, '''import socket,sys
with socket.socket(socket.AF_UNIX,socket.SOCK_STREAM) as s:
    try: s.connect(sys.argv[1])
    except PermissionError: sys.exit(0)
raise AssertionError('unauthorized socket connection')
''', sock_path)
            client_code = '''import os,socket,sys
assert os.getuid()==os.geteuid()==int(sys.argv[2]) and not os.getgroups()
with socket.socket(socket.AF_UNIX,socket.SOCK_STREAM) as s:
    s.settimeout(10); s.connect(sys.argv[1]); s.sendall(b'synthetic request'); s.shutdown(socket.SHUT_WR)
    chunks=[]
    while chunk:=s.recv(1024): chunks.append(chunk)
    assert b''.join(chunks)==b'SYNTHETIC_CHECK_SOCKET_OK\\n'
'''
            client = subprocess.Popen(identity(API) + [shutil.which('python3'), '-c', client_code, str(sock_path), str(API)])
            try:
                with server.accept()[0] as connection:
                    # Accepted socket is inherited by a distinct, unprivileged signer (not a proxy process).
                    subprocess.run(identity(SIGNER) + [shutil.which('node'), str(worker_file), str(keys), str(documents), KEY_ID,
                                   str(SIGNER), str(API), str(signer_db), str(document)],
                                   stdin=connection, stdout=connection, timeout=10, check=True)
                require(client.wait(timeout=10) == 0, 'API socket round trip failed')
            finally:
                if client.poll() is None:
                    client.kill()
                    client.wait()
        print('XP_CHECK_DISPOSABLE_DISTINCT_UID_SOCKET_PASS')
        print('syntheticOnly=true actualDistinctUIDs=true signerKeyIsolation=true credentialIsolation=true signerDocumentWriteDenied=true outsiderSocketDenied=true systemdActivation=false runtimeAdmission=false')


if __name__ == '__main__':
    main()
