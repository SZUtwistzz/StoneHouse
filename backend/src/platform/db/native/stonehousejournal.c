/* SQLite's Unix VFS owns locking, recovery and the atomic super-journal commit.
 * A dual-volume writer scrubs its private rollback journal on retirement.
 * A main-only process missing the chat bind defers super-journal cleanup.
 * The extension is pinned because SQLite's Unix syscall table is process-wide. */
#define _POSIX_C_SOURCE 200809L
#ifdef __APPLE__
#define _DARWIN_C_SOURCE
#endif
#define _FILE_OFFSET_BITS 64
#include <sqlite3ext.h>
/* Apple ships the same public dispatch table with extension macros disabled. */
static const sqlite3_api_routines *sqlite_api;
#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <stdatomic.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#ifdef STONEHOUSE_JOURNAL_TEST
#include <signal.h>
static int fault(const char *point) {
  const char *value = getenv("STONEHOUSE_JOURNAL_TEST_FAULT");
  return value && strcmp(value, point) == 0;
}
#endif

static pthread_mutex_t install_lock = PTHREAD_MUTEX_INITIALIZER;
static _Atomic(char *) private_journal = NULL;
static _Atomic(char *) unseen_super_prefix = NULL;
static char unseen_chat_mode;
static atomic_int unavailable = 0;
static int (*unix_unlink)(const char *);
static int (*unix_truncate)(int, off_t);

static int fail(int error) {
  atomic_store(&unavailable, 1);
  errno = error;
  return -1;
}

static int same_inode(const struct stat *a, const struct stat *b) {
  return a->st_dev == b->st_dev && a->st_ino == b->st_ino;
}

static int sync_fd(int fd) {
  int rc;
  do { rc = fsync(fd); } while (rc < 0 && errno == EINTR);
  return rc;
}

static int zero_range(int fd, off_t offset, off_t end) {
  static const char zeros[64 * 1024] = {0};
  while (offset < end) {
    size_t amount = end - offset > (off_t)sizeof(zeros) ? sizeof(zeros) : (size_t)(end - offset);
    ssize_t written = pwrite(fd, zeros, amount, offset);
    if (written < 0 && errno == EINTR) continue;
    if (written <= 0) { if (written == 0) errno = EIO; return -1; }
    offset += written;
  }
  return 0;
}

/* A zero first byte makes the journal cold in SQLite's hot-journal check.
 * Change that single byte at SQLite's own finalization point, then sync it
 * before touching any other header byte or before-image. */
static int wipe_finalized(int fd, const struct stat *st) {
  if (!S_ISREG(st->st_mode) || st->st_nlink != 1) { errno = EIO; return -1; }
  if (st->st_size == 0) return 0;
#ifdef STONEHOUSE_JOURNAL_TEST
  if (fault("before-header")) kill(getpid(), SIGKILL);
#endif
  if (zero_range(fd, 0, 1) < 0 || sync_fd(fd) < 0) return -1;
#ifdef STONEHOUSE_JOURNAL_TEST
  if (fault("after-header-sync")) kill(getpid(), SIGKILL);
  if (fault("scrub-io-error")) { errno = EIO; return -1; }
#endif
  return zero_range(fd, 1, st->st_size) < 0 ? -1 : sync_fd(fd);
}

static int guarded_unlink(const char *path) {
#ifdef STONEHOUSE_JOURNAL_TEST
  if (fault("before-super-delete") && strstr(path, "-mj")) kill(getpid(), SIGKILL);
#endif
  /* A main-only container can roll back its own hot child journal. It cannot
   * prove a super-journal is stale when SQLite cannot see the other volume.
   * Defer that cleanup to the process with both participants. This mode
   * never attaches another database or commits a multi-database transaction. */
  const char *prefix = atomic_load(&unseen_super_prefix);
  if (prefix && strncmp(path, prefix, strlen(prefix)) == 0) return 0;
  const char *target = atomic_load(&private_journal);
  if (!target || strcmp(path, target) != 0) return unix_unlink(path);
  int fd = open(path, O_RDWR | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK);
  if (fd < 0) return errno == ENOENT ? -1 : fail(errno);
  struct stat opened, named;
  int error = 0;
  if (fstat(fd, &opened) < 0 || lstat(path, &named) < 0) error = errno;
  else if (!same_inode(&opened, &named)) error = EIO;
  else if (wipe_finalized(fd, &opened) < 0 || lstat(path, &named) < 0) error = errno;
  else if (!same_inode(&opened, &named)) error = EIO;
  else if (unix_unlink(path) < 0) error = errno;
  if (close(fd) < 0 && !error) error = errno;
  return error ? fail(error) : 0;
}

static int guarded_truncate(int fd, off_t size) {
  const char *target = atomic_load(&private_journal);
  if (!target) return unix_truncate(fd, size);
  struct stat named, opened;
  if (lstat(target, &named) < 0) return errno == ENOENT ? unix_truncate(fd, size) : fail(errno);
  if (fstat(fd, &opened) < 0) return fail(errno);
  if (!same_inode(&opened, &named) || size >= opened.st_size) return unix_truncate(fd, size);
  /* A nonzero shrink can move an active super-journal trailer during phase
   * one. A fresh DELETE journal has no old tail. Preserve recovery bytes and
   * abort rather than partially erasing a live rollback record. */
  if (size != 0) return fail(EIO);
  if (wipe_finalized(fd, &opened) < 0) return fail(errno);
#ifdef STONEHOUSE_JOURNAL_TEST
  if (fault("truncate-after-wipe")) kill(getpid(), SIGKILL);
#endif
  if (unix_truncate(fd, 0) < 0) return fail(errno);
  return 0;
}

static void configure(sqlite3_context *ctx, int argc, sqlite3_value **argv) {
  (void)argc;
  const char *path = (const char *)sqlite_api->value_text(argv[0]);
  if (!path || *path != '/' || (int)strlen(path) != sqlite_api->value_bytes(argv[0])) {
    sqlite_api->result_error(ctx, "invalid private journal path", -1);
    return;
  }
  sqlite3_vfs *vfs = sqlite_api->vfs_find(NULL);
  if (!vfs || strcmp(vfs->zName, "unix") != 0 || vfs->iVersion < 3 ||
      !vfs->xGetSystemCall || !vfs->xSetSystemCall) {
    sqlite_api->result_error(ctx, "unsupported SQLite Unix VFS", -1);
    return;
  }
  pthread_mutex_lock(&install_lock);
  int primary_only = sqlite_api->user_data(ctx) == &unseen_chat_mode;
  _Atomic(char *) *setting = primary_only ? &unseen_super_prefix : &private_journal;
  const char *installed = atomic_load(setting);
  int ok = 0;
  if (atomic_load(primary_only ? &private_journal : &unseen_super_prefix)) {
    /* Opposite roles must use separate processes. A normal dual-file
     * writer must be able to unlink its own super-journal to commit. */
    ok = 0;
  } else if (installed) {
    ok = strcmp(installed, path) == 0;
  } else {
    unix_unlink = (int (*)(const char *))vfs->xGetSystemCall(vfs, "unlink");
    unix_truncate = (int (*)(int, off_t))vfs->xGetSystemCall(vfs, "ftruncate");
    char *copy = sqlite_api->mprintf("%s", path);
    if (copy && unix_unlink && unix_truncate &&
        vfs->xSetSystemCall(vfs, "unlink", (sqlite3_syscall_ptr)guarded_unlink) == SQLITE_OK) {
      if (vfs->xSetSystemCall(vfs, "ftruncate", (sqlite3_syscall_ptr)guarded_truncate) == SQLITE_OK) {
        atomic_store(setting, copy);
        copy = NULL;
        ok = 1;
      } else {
        vfs->xSetSystemCall(vfs, "unlink", (sqlite3_syscall_ptr)unix_unlink);
      }
    }
    sqlite_api->free(copy);
  }
  ok = ok && vfs->xGetSystemCall(vfs, "unlink") == (sqlite3_syscall_ptr)guarded_unlink &&
       vfs->xGetSystemCall(vfs, "ftruncate") == (sqlite3_syscall_ptr)guarded_truncate;
  pthread_mutex_unlock(&install_lock);
  if (!ok || atomic_load(&unavailable)) sqlite_api->result_error(ctx, "private journal guard unavailable", -1);
  else sqlite_api->result_int(ctx, 1);
}

/* Called only after SQLite has recovered the private database and holds its
 * RESERVED lock, before writing anything in that transaction. A valid header
 * must always be left to the pager, including a journal from another writer. */
static void clean_cold(sqlite3_context *ctx, int argc, sqlite3_value **argv) {
  (void)argc; (void)argv;
  const char *path = atomic_load(&private_journal);
  if (!path || atomic_load(&unavailable)) goto failed;
  int fd = open(path, O_RDONLY | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK);
  if (fd < 0) {
    if (errno == ENOENT) { sqlite_api->result_int(ctx, 1); return; }
    goto failed;
  }
  unsigned char first = 0;
  struct stat st;
  ssize_t n = -1;
  if (fstat(fd, &st) == 0 && S_ISREG(st.st_mode) && st.st_nlink == 1) {
    do { n = pread(fd, &first, 1, 0); } while (n < 0 && errno == EINTR);
  }
  if (close(fd) < 0 || n < 0 || first != 0) goto failed;
  sqlite3_vfs *vfs = sqlite_api->vfs_find(NULL);
  if (vfs->xDelete(vfs, path, 1) != SQLITE_OK) goto failed;
  sqlite_api->result_int(ctx, 1);
  return;
failed:
  sqlite_api->result_error(ctx, "private rollback journal needs recovery", -1);
}

static void check(sqlite3_context *ctx, int argc, sqlite3_value **argv) {
  (void)argc; (void)argv;
  if (atomic_load(&unavailable)) sqlite_api->result_error(ctx, "private rollback journal cleanup failed", -1);
  else sqlite_api->result_int(ctx, 1);
}

__attribute__((visibility("default")))
int sqlite3_stonehousejournal_init(sqlite3 *db, char **error, const sqlite3_api_routines *api) {
  (void)error;
  sqlite_api = api;
  const int flags = SQLITE_UTF8 | SQLITE_DIRECTONLY;
  int rc = sqlite_api->create_function(db, "stonehouse_guard_configure", 1, flags, NULL, configure, NULL, NULL);
  if (rc == SQLITE_OK) rc = sqlite_api->create_function(db, "stonehouse_guard_unseen_chat", 1, flags, &unseen_chat_mode, configure, NULL, NULL);
  if (rc == SQLITE_OK) rc = sqlite_api->create_function(db, "stonehouse_guard_clean_cold", 0, flags, NULL, clean_cold, NULL, NULL);
  if (rc == SQLITE_OK) rc = sqlite_api->create_function(db, "stonehouse_guard_check", 0, flags, NULL, check, NULL, NULL);
  return rc == SQLITE_OK ? SQLITE_OK_LOAD_PERMANENTLY : rc;
}
