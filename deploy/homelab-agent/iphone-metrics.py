"""Run on the paired iPhone in a-Shell mini. Reports one hardware sample."""
import ctypes as ct
import http.client
import json
import os
import shutil
import time
from urllib.parse import urlsplit

RECEIVER = "__STONEHOUSE_RECEIVER__"
SYSTEM = ct.CDLL("/usr/lib/libSystem.B.dylib")
GIB = 1024 ** 3
MAX_ATTEMPTS = 3
RETRY_DELAY_SECONDS = 1.5


def sysctl(name):
    size = ct.c_size_t()
    key = name.encode()
    if SYSTEM.sysctlbyname(key, None, ct.byref(size), None, 0) or not 0 < size.value <= 4096:
        return b""
    value = ct.create_string_buffer(size.value)
    if SYSTEM.sysctlbyname(key, value, ct.byref(size), None, 0):
        return b""
    return value.raw[:size.value]


def statistics(function, host, flavor, capacity):
    # Darwin returns a count of 32-bit words. CPU ticks and VM free_count are natural_t.
    words = (ct.c_uint32 * capacity)()
    count = ct.c_uint32(capacity)
    if function(host, flavor, words, ct.byref(count)) == 0:
        return list(words[:count.value])
    return []


def gpu_name():
    metal = ct.CDLL("/System/Library/Frameworks/Metal.framework/Metal")
    objc = ct.CDLL("/usr/lib/libobjc.A.dylib")
    metal.MTLCreateSystemDefaultDevice.restype = ct.c_void_p
    objc.sel_registerName.argtypes = [ct.c_char_p]
    objc.sel_registerName.restype = ct.c_void_p
    message = ct.CFUNCTYPE(ct.c_void_p, ct.c_void_p, ct.c_void_p)(("objc_msgSend", objc))
    gpu = metal.MTLCreateSystemDefaultDevice()
    if not gpu:
        return None
    try:
        name = message(gpu, objc.sel_registerName(b"name"))
        ptr = message(name, objc.sel_registerName(b"UTF8String"))
        return ct.string_at(ptr).decode() if ptr else None
    finally:
        objc.objc_release.argtypes = [ct.c_void_p]
        objc.objc_release.restype = None
        objc.objc_release(gpu)


def snapshot():
    metrics = {}
    host = SYSTEM.mach_host_self()
    ticks = statistics(SYSTEM.host_statistics, host, 3, 4)
    if len(ticks) == 4:
        time.sleep(1)
        after = statistics(SYSTEM.host_statistics, host, 3, 4)
        if len(after) == 4:
            delta = [(b - a) % (2 ** 32) for a, b in zip(ticks, after)]
            if sum(delta):
                metrics["cpuPercent"] = round(100 * (1 - delta[2] / sum(delta)), 1)

    model = sysctl("machdep.cpu.brand_string").rstrip(b"\x00").decode()
    cores = int.from_bytes(sysctl("hw.ncpu"), "little")
    if model or cores:
        metrics["cpuModel"] = model or f"{cores} 核 CPU"
    total = int.from_bytes(sysctl("hw.memsize"), "little")
    vm = statistics(SYSTEM.host_statistics64, host, 4, 128)
    if vm and total:
        free = vm[0] * os.sysconf("SC_PAGE_SIZE")
        if 0 <= free <= total:
            metrics.update(memTotalGb=round(total / GIB, 2), memUsedGb=round((total - free) / GIB, 2))
    disk = shutil.disk_usage(os.path.expanduser("~"))
    metrics.update(diskTotalGb=round(disk.total / GIB, 2), diskUsedGb=round(disk.used / GIB, 2))
    try:
        gpu = gpu_name()
        if gpu:
            metrics["gpuModel"] = gpu
    except (OSError, AttributeError, UnicodeError):
        pass
    return metrics


def post_with_retry(endpoint, data):
    url = urlsplit(endpoint)
    payload = json.dumps(data)
    last_error = None
    for attempt in range(1, MAX_ATTEMPTS + 1):
        connection = http.client.HTTPConnection(url.hostname, url.port, timeout=15)
        try:
            connection.request("POST", url.path, payload, {"Content-Type": "application/json"})
            status = connection.getresponse().status
            if status == 204:
                return status
            last_error = f"HTTP {status}"
            if 400 <= status < 500:
                return status
        except (OSError, http.client.HTTPException) as exc:
            last_error = str(exc)
        finally:
            connection.close()
        if attempt < MAX_ATTEMPTS:
            time.sleep(RETRY_DELAY_SECONDS * attempt)
    raise SystemExit(f"采样已完成，上报失败（已重试 {MAX_ATTEMPTS} 次：{last_error}）。")


def main():
    if not sysctl("hw.machine").startswith(b"iPhone"):
        raise SystemExit("请在 iPhone 的 a-Shell mini 中运行。")
    data = snapshot()
    print(json.dumps(data, ensure_ascii=False))
    status = post_with_retry(RECEIVER, data)
    if status != 204:
        raise SystemExit(f"采样已完成，上报失败（HTTP {status}）。")
    print("Stone House 已收到 iPhone 硬件采样。")


if __name__ == "__main__":
    main()
