// Replace exactly one reviewed regular file. Keep directory descriptors pinned
// across checks and use an atomic exchange so a concurrent replacement can be
// recovered.
#if defined(__linux__)
#define _GNU_SOURCE
#include <linux/fs.h>
#include <linux/limits.h>
#include <openssl/evp.h>
#include <sys/ioctl.h>
#include <sys/xattr.h>
#elif defined(__APPLE__)
#include <CommonCrypto/CommonDigest.h>
#include <copyfile.h>
#else
#error "coding-edit requires a native atomic file exchange"
#endif
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#define LIMIT (256 * 1024)
static int walk(int parent, char *parts) {
  char *part;
  while ((part = strsep(&parts, "/")) != NULL) {
    if (!part[0] || !strcmp(part, ".") || !strcmp(part, ".."))
      return -1;
    int next = openat(parent, part, O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
    close(parent);
    if (next < 0)
      return -1;
    parent = next;
  }
  return parent;
}
static int matches(int fd, const char *expected) {
  struct stat st;
  if (fd < 0 || fstat(fd, &st) || !S_ISREG(st.st_mode) || st.st_nlink != 1 ||
      st.st_size > LIMIT || lseek(fd, 0, SEEK_SET) < 0)
    return 0;
  unsigned char buf[8192], hash[32];
#if defined(__linux__)
  EVP_MD_CTX *ctx = EVP_MD_CTX_new();
  if (!ctx)
    return 0;
  int ok = EVP_DigestInit_ex(ctx, EVP_sha256(), NULL);
  ssize_t n = 0, total = 0;
  while (ok && (n = read(fd, buf, sizeof(buf))) > 0)
    ok = (total += n) <= LIMIT && EVP_DigestUpdate(ctx, buf, (size_t)n);
  unsigned int length = 0;
  ok = ok && n == 0 && total == st.st_size &&
       EVP_DigestFinal_ex(ctx, hash, &length) && length == sizeof(hash);
  EVP_MD_CTX_free(ctx);
  if (!ok)
    return 0;
#else
  CC_SHA256_CTX ctx;
  CC_SHA256_Init(&ctx);
  ssize_t n, total = 0;
  while ((n = read(fd, buf, sizeof(buf))) > 0) {
    if ((total += n) > LIMIT)
      return 0;
    CC_SHA256_Update(&ctx, buf, (CC_LONG)n);
  }
  if (n < 0 || total != st.st_size)
    return 0;
  CC_SHA256_Final(hash, &ctx);
#endif
  char hex[65];
  for (size_t i = 0; i < sizeof(hash); ++i)
    snprintf(hex + i * 2, 3, "%02x", hash[i]);
  return !strcmp(hex, expected);
}
static int same(int parent, const char *name, int fd) {
  struct stat a, b;
  return !fstat(fd, &a) && !fstatat(parent, name, &b, AT_SYMLINK_NOFOLLOW) &&
         a.st_dev == b.st_dev && a.st_ino == b.st_ino;
}
#if defined(__linux__)
// Only copy attributes whose semantics permit replacement with changed bytes.
// In particular, do not transfer capabilities, integrity signatures, or set-ID
// bits to a new payload. Refuse unrecognized attributes rather than drop them.
static int transferable(const char *name) {
  return !strncmp(name, "user.", 5) ||
         !strcmp(name, "system.posix_acl_access") ||
         !strcmp(name, "security.selinux") ||
         !strcmp(name, "security.SMACK64") ||
         !strcmp(name, "security.SMACK64EXEC") ||
         !strcmp(name, "security.SMACK64MMAP") ||
         !strcmp(name, "security.SMACK64TRANSMUTE");
}
static int xattrs(int from, int to, int copy) {
  // Linux caps both the list and individual values at 64 KiB. Any error,
  // including unsupported enumeration, leaves the original inode in place.
  char names[XATTR_LIST_MAX];
  unsigned char value[XATTR_SIZE_MAX], other[XATTR_SIZE_MAX];
  ssize_t size = flistxattr(from, names, sizeof(names));
  if (size < 0)
    return -1;
  for (const char *name = names; name < names + size; name += strlen(name) + 1) {
    if (!transferable(name))
      return -1;
    ssize_t len = fgetxattr(from, name, value, sizeof(value));
    if (len < 0)
      return -1;
    ssize_t got = fgetxattr(to, name, other, sizeof(other));
    if (got == len && !memcmp(value, other, (size_t)len))
      continue;
    if (!copy || (got < 0 && errno != ENODATA) ||
        fsetxattr(to, name, value, (size_t)len, 0))
      return -1;
  }
  return 0;
}
static int unchanged_since(int fd, const struct stat *before) {
  struct stat now;
  return !fstat(fd, &now) && now.st_ctim.tv_sec == before->st_ctim.tv_sec &&
         now.st_ctim.tv_nsec == before->st_ctim.tv_nsec;
}
static int metadata_matches(int old, int next) {
  struct stat a, b;
  struct fsxattr xa, xb;
  int fa, fb;
  // Do not set filesystem-specific flags or project IDs. If the staging file
  // did not inherit the same policy (or the FS cannot report it), refuse it.
  return !fstat(old, &a) && !fstat(next, &b) &&
         a.st_uid == b.st_uid && a.st_gid == b.st_gid && a.st_mode == b.st_mode &&
         !(a.st_mode & (S_ISUID | S_ISGID)) &&
         !ioctl(old, FS_IOC_GETFLAGS, &fa) && !ioctl(next, FS_IOC_GETFLAGS, &fb) &&
         fa == fb && !ioctl(old, FS_IOC_FSGETXATTR, &xa) &&
         !ioctl(next, FS_IOC_FSGETXATTR, &xb) && xa.fsx_xflags == xb.fsx_xflags &&
         xa.fsx_projid == xb.fsx_projid && xa.fsx_extsize == xb.fsx_extsize &&
         xa.fsx_cowextsize == xb.fsx_cowextsize &&
         !xattrs(old, next, 0) && !xattrs(next, old, 0);
}
static int copy_metadata(int old, int next) {
  struct stat a, b;
  if (fstat(old, &a) || fstat(next, &b) || (a.st_mode & (S_ISUID | S_ISGID)))
    return -1;
  if ((a.st_uid != b.st_uid || a.st_gid != b.st_gid) &&
      fchown(next, a.st_uid, a.st_gid))
    return -1;
  if (fchmod(next, a.st_mode & 07777) || xattrs(old, next, 1))
    return -1;
  return metadata_matches(old, next) ? 0 : -1;
}
static int exchange(int parent, const char *name, const char *backup) {
  return renameat2(parent, name, parent, backup, RENAME_EXCHANGE);
}
#else
static int copy_metadata(int old, int next) {
  return fcopyfile(old, next, NULL, COPYFILE_METADATA);
}
static int exchange(int parent, const char *name, const char *backup) {
  return renameatx_np(parent, name, parent, backup, RENAME_SWAP);
}
#endif
int main(int argc, char **argv) {
  if (argc != 8 || argv[1][0] != '/' || strlen(argv[5]) != 64 ||
      strlen(argv[6]) != 64 || strlen(argv[7]) != 36 || strchr(argv[7], '/'))
    return 2;
  int parent = walk(open("/", O_RDONLY | O_DIRECTORY), argv[1] + 1);
  struct stat root;
  if (parent < 0 || fstat(parent, &root) ||
      (unsigned long long)root.st_dev != strtoull(argv[2], NULL, 10) ||
      (unsigned long long)root.st_ino != strtoull(argv[3], NULL, 10))
    return 3;
  char *name = strrchr(argv[4], '/');
  if (name) {
    *name++ = 0;
    parent = walk(parent, argv[4]);
  } else
    name = argv[4];
  if (parent < 0 || !*name || name[0] == '.')
    return 3;
  int old = openat(parent, name, O_RDONLY | O_NONBLOCK | O_NOFOLLOW);
  if (!matches(old, argv[5]))
    return 3;
  char backup[80];
  snprintf(backup, sizeof(backup), ".wolfpack-recovery-%s", argv[7]);
  int next =
      openat(parent, backup, O_RDWR | O_CREAT | O_EXCL | O_NOFOLLOW, 0600);
  if (next < 0)
    return errno == EEXIST ? 5 : 4;
  int status = 4;
  unsigned char buf[8192];
  ssize_t n, total = 0;
  while ((n = read(STDIN_FILENO, buf, sizeof(buf))) > 0) {
    if ((total += n) > LIMIT || write(next, buf, (size_t)n) != n)
      goto cleanup;
  }
#if defined(__linux__)
  struct stat old_meta, next_meta;
  if (fstat(old, &old_meta))
    goto cleanup;
#endif
  if (n < 0 || !matches(next, argv[6]) || copy_metadata(old, next) || fsync(next))
    goto cleanup;
  if (!same(parent, name, old) || !matches(old, argv[5])) {
    status = 3;
    goto cleanup;
  }
#if defined(__linux__)
  if (fstat(next, &next_meta) || !matches(next, argv[6]) ||
      !metadata_matches(old, next) || !unchanged_since(old, &old_meta) || !unchanged_since(next, &next_meta) ||
      !same(parent, backup, next))
    goto cleanup;
#endif
  if (exchange(parent, name, backup))
    goto cleanup;
  if (!same(parent, backup, old) || !matches(old, argv[5]) ||
#if defined(__linux__)
      !matches(next, argv[6]) || !metadata_matches(old, next) ||
#endif
      !same(parent, name, next)) {
#if defined(__linux__)
    // The installed inode's metadata may belong to a concurrent writer.
    // Preserve both files whenever the exchange result cannot be verified.
    (void)fsync(parent);
    return 5;
#else
    if (!same(parent, name, next) || !matches(next, argv[6]) ||
        exchange(parent, name, backup))
      return 5; // Preserve displaced data for manual reconciliation.
    status = 3;
#endif
  } else
    status = 0;
cleanup:
  if (!same(parent, backup, status == 0 ? old : next) ||
      unlinkat(parent, backup, 0))
    return 5;
  (void)fsync(parent);
  return status;
}
