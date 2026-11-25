# Invoked over the deployment SSH connection. The seed is read from stdin.
import os, stat, sys, uuid
base = "/srv/stone-house-private"
root = os.open(base + "/data", os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
info = os.fstat(root)
if info.st_dev != os.stat(base).st_dev or info.st_uid != 1000 or info.st_gid != 1000 or stat.S_IMODE(info.st_mode) != 0o700: sys.exit(30)
name = "owner-totp"
try:
    os.stat(name, dir_fd=root, follow_symlinks=False)
except FileNotFoundError:
    pass
else:
    sys.exit(17)
if sys.argv[1] != "write": sys.exit(0)
seed = bytearray(sys.stdin.buffer.read(33))
try:
    if len(seed) != 32 or any(b not in b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567" for b in seed): sys.exit(31)
    pending = name + ".pending-" + uuid.uuid4().hex
    fd = os.open(pending, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o400, dir_fd=root)
    try:
        with os.fdopen(fd, "wb") as out:
            os.fchown(out.fileno(), 1000, 1000)
            os.fchmod(out.fileno(), 0o400)
            out.write(seed)
            out.flush()
            os.fsync(out.fileno())
        try:
            os.link(pending, name, src_dir_fd=root, dst_dir_fd=root, follow_symlinks=False)
        except FileExistsError:
            sys.exit(17)
    finally:
        os.unlink(pending, dir_fd=root)
        os.fsync(root)
finally:
    seed[:] = bytearray(len(seed))
