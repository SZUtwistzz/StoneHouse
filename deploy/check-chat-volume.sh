#!/bin/sh
# Read-only preflight on the Linux host. stdout is non-secret evidence for the optional Compose override.
set -eu
exec python3 - <<'PY'
import json, os, re, subprocess, sys
from pathlib import Path

def require(ok, message):
    if not ok:
        raise ValueError(message)

def command(*args):
    return subprocess.check_output(args, text=True, stderr=subprocess.DEVNULL).strip()

def attr(path):
    return path.read_text().strip()

def block(number):
    require(re.fullmatch(r'\d+:\d+', number), '无法识别块设备编号')
    return (Path('/sys/dev/block') / number).resolve(strict=True)

def disk(node):
    if (node / 'partition').exists():
        node = node.parent
    require(node.is_relative_to('/sys/devices') and not node.is_relative_to('/sys/devices/virtual')
            and (node / 'device').exists() and not list((node / 'slaves').iterdir())
            and 'DEVTYPE=disk' in attr(node / 'uevent').splitlines(),
            '底层设备必须是可核验的独立磁盘')
    return attr(node / 'dev')

def parents(number, seen=()):
    require(number not in seen and len(seen) < 20, '设备依赖无效')
    node = block(number)
    if (node / 'partition').exists():
        node = node.parent
    if (node / 'loop').is_dir():
        # Use the kernel's backing-file device ID, even when the pathname was moved or unlinked.
        backing = command('losetup', '--list', '--noheadings', '--output', 'BACK-MAJ:MIN', '/dev/' + node.name)
        return parents(backing, (*seen, number))
    slaves = list((node / 'slaves').iterdir())
    if slaves:
        return set.union(*(parents(attr(s / 'dev'), (*seen, number)) for s in slaves))
    return {disk(node)}

def preflight():
    require(os.geteuid() == 0, '请在云主机使用 sudo 执行磁盘核对')
    base = Path('/srv/stone-house-chat')
    directory = base / 'data'
    require(directory.resolve(strict=True) == directory and directory.is_dir(), '聊天数据目录缺失或包含符号链接')
    chat = command('findmnt', '-n', '-o', 'MAJ:MIN', '--mountpoint', str(base))
    require(command('findmnt', '-n', '-o', 'MAJ:MIN', '--target', str(directory)) == chat, '数据子目录使用了其他挂载')
    mail = command('findmnt', '-n', '-o', 'MAJ:MIN', '--target', '/srv/stone-house-private/data')
    root = command('findmnt', '-n', '-o', 'MAJ:MIN', '--mountpoint', '/')
    require(chat != mail and chat != root, '聊天盘与工作台或系统盘相同')
    mapper = block(chat)
    uuid = attr(mapper / 'dm/uuid')
    require(attr(mapper / 'dm/name') == 'stone-house-chat' and attr(mapper / 'dm/suspended') == '0'
            and attr(mapper / 'ro') == '0', '聊天映射器名称、可写或活动状态不符')
    require(re.fullmatch(r'CRYPT-LUKS2-[0-9a-fA-F]{32}-stone-house-chat', uuid), '聊天卷需要 LUKS2')
    slaves = list((mapper / 'slaves').iterdir())
    require(len(slaves) == 1, '聊天映射器必须直接使用单个块设备')
    slave = slaves[0].resolve(strict=True)
    device = '/dev/' + slave.name
    command('cryptsetup', 'isLuks', '--type', 'luks2', device)
    require(command('cryptsetup', 'luksUUID', device).replace('-', '').lower() == uuid.split('-')[2].lower(), 'LUKS2 头与活动映射器不符')
    candidate = disk(slave)
    excluded = parents(root) | parents(mail)
    require(candidate not in excluded, '聊天数据与系统或邮箱位于同一块底层磁盘')
    return dict(bootId=attr(Path('/proc/sys/kernel/random/boot_id')), chatDevice=chat, mailDevice=mail,
                chatUuid=uuid, chatDisk=candidate, excludedDisks=sorted(excluded))

try:
    print(json.dumps(preflight(), separators=(',', ':')))
except (OSError, ValueError, subprocess.CalledProcessError) as err:
    print(str(err) if isinstance(err, ValueError) else '无法核实聊天卷、系统盘或邮箱盘，请检查宿主机挂载与块设备。', file=sys.stderr)
    sys.exit(1)
PY
