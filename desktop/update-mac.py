"""macOS install helper, run by Arena-1's private Python with -I -B -S.

The parent supplies the bundled source in memory. No Python or shell code is
loaded from the replacement app to authorize or perform the replacement.
"""
import ctypes
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import stat
import subprocess
import sys
import time
import unicodedata
import zipfile

APP = "Arena-1.app"
IDENTIFIER = "io.github.rm-arena.arena-1"


def require(condition, message):
    if not condition:
        raise ValueError(message)


def unpack(archive, stage, digest):
    # Extract regular files exclusively into an empty private directory, then
    # create validated relative framework links. No writes can follow a link.
    require(stat.S_ISREG(archive.lstat().st_mode), "安装包路径无效。")
    with archive.open("rb") as stream:
        require(hashlib.file_digest(stream, "sha256").hexdigest() == digest, "安装包 SHA-256 校验不一致。")
        with zipfile.ZipFile(stream) as package:
            links = []
            seen = set()
            require(sum(e.file_size for e in package.infolist()) <= 4 * 1024**3, "更新包展开体积异常。")
            for item in package.infolist():
                name = item.filename.removesuffix("/")
                parts = name.split("/")
                require(item.orig_filename == item.filename and parts[0] == APP
                        and not {"", ".", ".."}.intersection(parts)
                        and ":" not in name and "\\" not in name, "更新包内的路径无效。")
                key = unicodedata.normalize("NFD", name).casefold()
                require(key not in seen, "更新包中存在重复路径。")
                seen.add(key)
                dst = stage / name
                mode = item.external_attr >> 16
                if item.is_dir():
                    dst.mkdir(parents=True, exist_ok=True)
                elif stat.S_ISLNK(mode):
                    require(item.file_size < 4096, "更新包内的链接无效。")
                    target = package.read(item).decode("utf-8")
                    require(not target.startswith("/") and ".." not in target.split("/")
                            and ":" not in target and "\\" not in target, "更新包内的链接目标无效。")
                    links.append((dst, target))
                else:
                    require(stat.S_ISREG(mode), "更新包包含不支持的文件。")
                    dst.parent.mkdir(parents=True, exist_ok=True)
                    with package.open(item) as src, dst.open("xb") as out:
                        shutil.copyfileobj(src, out, 1024 * 1024)
                    dst.chmod(0o755 if mode & 0o111 else 0o644)
            for dst, target in links:
                dst.symlink_to(target)
    # Preserve an existing download quarantine attribute on the extracted app.
    xattr = "/usr/bin/xattr"
    attrs = subprocess.check_output([xattr, archive], text=True)
    if "com.apple.quarantine" in attrs.splitlines():
        flag = subprocess.check_output([xattr, "-px", "com.apple.quarantine", archive], text=True)
        subprocess.run([xattr, "-wx", "com.apple.quarantine", "".join(flag.split()), stage / APP], check=True)


def identity(bundle, arch):
    info = plistlib.loads((bundle / "Contents/Info.plist").read_bytes())
    require(info.get("CFBundleIdentifier") == IDENTIFIER and info.get("CFBundleExecutable") == "Arena-1",
            "应用标识与 Arena-1 不一致。")
    display = subprocess.run(["/usr/bin/codesign", "-d", "--verbose=4", "--arch", arch, bundle],
                             capture_output=True, text=True)
    require(display.returncode == 0, "安装包的签名或处理器架构不匹配。")
    fields = dict(line.split("=", 1) for line in display.stderr.splitlines() if "=" in line)
    require(fields.get("Identifier") == IDENTIFIER and re.fullmatch("[0-9a-f]{40}", fields.get("CDHash", "")),
            "应用签名标识无效。")
    team = fields.get("TeamIdentifier")
    require(team == "not set" or re.fullmatch("[A-Z0-9]{10}", team or ""), "签名团队标识无效。")
    s = bundle.lstat()
    require(stat.S_ISDIR(s.st_mode), "应用路径无效。")
    return [s.st_dev, s.st_ino, fields["CDHash"], team, info["CFBundleShortVersionString"]]


def verify(bundle, team):
    requirement = f'identifier "{IDENTIFIER}"'
    if team != "not set":
        requirement += f' and anchor apple generic and certificate leaf[subject.OU] = "{team}"'
    result = subprocess.run(["/usr/bin/codesign", "--verify", "--deep", "--strict", "--all-architectures",
                             "-R=" + requirement, bundle], capture_output=True)
    require(result.returncode == 0, "macOS 未能验证更新包的代码签名，请重新下载。")


def prepare(app, stage, archive, version, architecture, digest):
    require(architecture == "arm64", "macOS 版仅支持 Apple Silicon。")
    arch = architecture
    before = identity(app, arch)
    unpack(Path(archive), stage, digest)
    after = identity(stage / APP, arch)
    require(after[4] == version, "安装包与目标版本不一致。")
    require(before[3] == "not set" or before[3] == after[3], "新旧版本的签名团队不一致。")
    verify(stage / APP, after[3])
    return [arch, before, after]


def swap(app, replacement):
    # renamex_np with RENAME_SWAP never leaves an empty installation path.
    rename = ctypes.CDLL(None, use_errno=True).renamex_np
    if rename(os.fsencode(app), os.fsencode(replacement), 0x00000002) != 0:
        raise OSError(ctypes.get_errno(), "macOS 无法替换应用，请检查安装目录权限。")


def notify(message, smoke):
    if not smoke:
        subprocess.run(["/usr/bin/osascript", "-e", "on run argv",
                        "-e", 'display alert "Arena-1" message (item 1 of argv) as warning',
                        "-e", "end run", message], check=False)


def install(app, stage, ticket, pid, nonce, mode, data):
    arch, before, after = json.loads(ticket)
    candidate = stage / APP
    smoke = mode == "smoke"

    def check():
        require(identity(app, arch) == before and identity(candidate, arch) == after,
                "应用或安装包已更改，请重新检查更新。")
        verify(candidate, after[3])

    check()
    with (stage / "pending").open("x") as f:
        f.write(str(after[1]))
    # Pass only explicit arguments. Launch Services applies normal Gatekeeper policy.
    launch = ["/usr/bin/open", "-n", "-W"]
    if smoke and data:
        launch.extend(["--env", "RMUC_DESKTOP_DATA=" + data])
    launch.extend([app, "--args"])
    if smoke:
        launch.append("--smoke-test")
    print("ready", flush=True)
    for _ in range(900):
        try:
            os.kill(int(pid), 0)
        except ProcessLookupError:
            break
        time.sleep(0.1)
    else:
        shutil.rmtree(stage, ignore_errors=True)
        notify("原程序尚未退出，更新已取消。", smoke)
        return
    try:
        check()
        swap(app, candidate)
    except Exception:
        notify("应用未能替换，仍保留原版本。请重新打开 Arena-1。", smoke)
        return
    # Import all modules before swapping. Do not resolve lazy imports against
    # the Python libraries of the replacement application.
    sys.path[:] = [p.replace(str(app) + "/", str(candidate) + "/", 1) for p in sys.path]
    try:
        child = subprocess.Popen([*launch, "--arena-update=" + nonce], stdout=subprocess.DEVNULL,
                                 stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL)
    except OSError:
        child = None
    if child is not None:
        for _ in range(720):
            ended = child.poll() is not None
            if (stage / "ready").is_file():
                shutil.rmtree(stage, ignore_errors=True)
                return
            if ended:
                break
            time.sleep(0.25)
        else:
            # A slow but running app must never be replaced underneath itself.
            notify(f"新版仍在启动。已为你保留旧版，位置为 {candidate}", smoke)
            return
    try:
        require(identity(app, arch) == after and identity(candidate, arch) == before, "安装目录发生变化。")
        swap(app, candidate)
    except Exception:
        notify(f"启动失败。已保留原版本，位置为 {candidate}", smoke)
        return
    shutil.rmtree(stage, ignore_errors=True)
    try:
        subprocess.Popen(launch, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL)
    finally:
        notify("新版未能启动，已恢复原版本。", smoke)


if __name__ == "__main__":
    try:
        action, current, staging, *arguments = sys.argv[1:]
        target, folder = Path(current), Path(staging)
        if action == "prepare":
            print(json.dumps(prepare(target, folder, *arguments)))
        elif action == "install":
            install(target, folder, *arguments)
    except Exception as error:
        print(str(error) if type(error) in (ValueError, OSError) else "未能校验更新包，请重新下载。",
              file=sys.stderr)
        sys.exit(1)
