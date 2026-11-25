#!/usr/bin/env python3
"""深圳大学畅课交互式登录。运行在本人专用的 Selenium 独立浏览器环境中。"""

import argparse
import fcntl
import json
import os
import sys
import tempfile
import time
from urllib import error, parse, request

CAS = "https://authserver.szu.edu.cn/authserver/login"
COURSES = "https://lms.szu.edu.cn/user/courses"
GRID = "http://127.0.0.1:4444"
STATES = {
    "sign_in": "请在深大页面扫码，或填写学号和密码。",
    "verify": "学校要求额外验证，请在官方页面完成。",
    "rejected": "学校页面显示登录失败或访问受限，请查看页面提示。",
    "landing": "已经看到畅课导航，正在核实课程名单。",
    "loading": "正在等待课程名单加载。",
    "waiting": "正在等待学校完成跳转或验证。",
}

# Only return the form's readiness and public labels. Credentials stay in the form.
FORM = r"""
const visible = el => !!el && el.getClientRects().length > 0 &&
    getComputedStyle(el).visibility !== 'hidden';
const idField = document.querySelector('#username');
const passwordField = document.querySelector('#password[type=password]');
const button = document.querySelector('#login_submit');
const form = visible(idField) && visible(passwordField) && visible(button);
const filled = form && [idField,passwordField].every(el =>
    el.hasAttribute('placeholder') && !el.matches(':placeholder-shown'));
const text = document.body?.innerText || '';
const challenge = /请输入(?:短信|动态)?验证码|请完成(?:安全|滑块)验证|拖动滑块|请在手机上确认|多因子认证|双重认证|点击按钮进行验证/.test(text);
const alerts = [...document.querySelectorAll('[role=alert],[aria-live=assertive]')]
    .filter(visible).map(el => el.innerText).join('\n');
const rejected = /账号或密码错误|用户名或密码错误|密码错误|验证码错误|账号已锁定|访问被拒绝|尝试次数过多/.test(text) ||
    /登录失败|访问受限/.test(alerts) || /^(?:登录失败|访问受限)[。！!]?$/m.test(text);
"""

SNAPSHOT = r"""
const url = location.protocol === 'https:' ? location.origin + location.pathname : location.protocol;
if (!['https://authserver.szu.edu.cn','https://identity.szu.edu.cn','https://lms.szu.edu.cn'].includes(location.origin))
    return {url};
""" + FORM + r"""
const links = [...document.querySelectorAll('a[href]')].filter(visible);
const local = path => links.some(a => a.origin === location.origin && a.pathname === path);
const studentUI = location.origin === 'https://lms.szu.edu.cn' &&
    visible(document.querySelector('#semester-select_ms')) && local('/user/settings');
const courseCount = new Set(links.filter(a => a.origin === location.origin &&
    /^\/course\/\d+\/index\/?$/.test(a.pathname) && a.innerText.trim()).map(a=>a.pathname)).size;
const empty = /^(?:暂无课程|暂无符合条件的课程|没有符合条件的课程|没有找到符合条件的课程)[。！!]?$/m.test(text);
return {url, form, filled, challenge, rejected, studentUI, courseCount, empty,
        courseNav: local('/user/courses')};
"""

SUBMIT = r"""
if (location.origin !== 'https://authserver.szu.edu.cn' ||
    location.pathname !== '/authserver/login') return false;
""" + FORM + r"""
if (!filled || challenge || rejected || button.matches(':disabled,[aria-disabled=true]')) return false;
// Concurrent runs on the same form must not submit it twice.
const attempted = Symbol.for('stonehouse.szu.once');
if (button[attempted]) return false;
button[attempted] = true;
button.click();
return true;
"""


def page_state(url, shown):
    page = parse.urlsplit(url)
    if page.scheme != "https":
        return "waiting"
    if page.netloc in ("authserver.szu.edu.cn", "identity.szu.edu.cn"):
        if shown.get("rejected"):
            return "rejected"
        if shown.get("challenge"):
            return "verify"
        if page.netloc == "authserver.szu.edu.cn" and page.path == "/authserver/login" and shown.get("form"):
            return "sign_in"
        return "waiting"
    if page.netloc == "lms.szu.edu.cn":
        if page.path.rstrip("/") == "/user/courses":
            if shown.get("studentUI") and (shown.get("courseCount", 0) > 0 or shown.get("empty")):
                return "ready"
            return "loading"
        if shown.get("courseNav") or page.path == "/user/index" or page.path.startswith("/course/"):
            return "landing"
    return "waiting"


class DriverError(Exception):
    pass


def grid(method, path, payload=None):
    body = None if payload is None else json.dumps(payload).encode()
    req = request.Request(GRID + path, data=body, method=method,
                          headers={"Content-Type": "application/json"})
    try:
        # The local Grid is reached directly even when the host has an HTTP proxy.
        with request.build_opener(request.ProxyHandler({})).open(req, timeout=25) as response:
            return json.load(response)["value"]
    except error.HTTPError as exc:
        try:
            reason = json.load(exc)["value"]["error"]
        except (ValueError, KeyError, TypeError):
            reason = str(exc.code)
        raise DriverError("浏览器操作未完成（%s）。" % reason) from None
    except (OSError, ValueError, KeyError):
        raise DriverError("无法连接本机 4444 端口的 Selenium 独立浏览器。") from None


class Browser:
    def __init__(self, session_id):
        self.path = "/session/" + parse.quote(session_id, safe="")

    def script(self, source):
        return grid("POST", self.path + "/execute/sync", {"script": source, "args": []})

    def snapshot(self):
        shown = self.script(SNAPSHOT)
        return shown["url"], shown

    def submit_form(self):
        return self.script(SUBMIT)

    def open_courses(self):
        grid("POST", self.path + "/url", {"url": COURSES})

    def prepare_course_timezone(self):
        zone = "return Intl.DateTimeFormat().resolvedOptions().timeZone"
        if self.script(zone) == "Asia/Shanghai":
            return
        grid("POST", self.path + "/goog/cdp/execute",
             {"cmd": "Emulation.setTimezoneOverride", "params": {"timezoneId": "Asia/Shanghai"}})
        if self.script(zone) != "Asia/Shanghai":
            raise DriverError("浏览器未切换到北京时间，课程截止时间仍待核实。")


def attach(create):
    lock_path = os.path.join(tempfile.gettempdir(), "stone-szu-grid-%d.lock" % os.getuid())
    flags = os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW
    with os.fdopen(os.open(lock_path, flags, 0o600), "r+") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        nodes = grid("GET", "/status")["nodes"]
        sessions = [slot["session"]["sessionId"] for node in nodes
                    for slot in node["slots"] if slot.get("session")]
        if len(sessions) == 1:
            return Browser(sessions[0])
        if sessions:
            raise DriverError("这个 Grid 有多个会话，请使用本人专用的单浏览器环境。")
        if not create:
            raise DriverError("当前没有浏览器会话，请先运行 start。")
        chrome = {"args": ["--incognito", "--lang=zh-CN", "--disable-sync"],
                  "prefs": {"credentials_enable_service": False,
                            "profile.password_manager_enabled": False}}
        opts = {"browserName": "chrome", "pageLoadStrategy": "eager", "goog:chromeOptions": chrome}
        session = grid("POST", "/session", {"capabilities": {"alwaysMatch": opts}})
        browser = Browser(session["sessionId"])
        browser.open_courses()
        return browser


def submit_once(browser):
    url, shown = browser.snapshot()
    return bool(page_state(url, shown) == "sign_in" and shown.get("filled") and browser.submit_form())


def run(browser, mode, timeout):
    url, shown = browser.snapshot()
    if mode == "start" and url in ("about:", "data:"):
        browser.open_courses()
    if mode == "submit" and page_state(url, shown) == "sign_in":
        if not submit_once(browser):
            print("等待本人在学校表单填完两项，或查看页面已有的提交提示。", flush=True)
            return 2
        print("已在深大原表单提交一次，正在等待校方结果。", flush=True)
    last = None
    opened_roster = False
    deadline = time.monotonic() + timeout
    while True:
        url, shown = browser.snapshot()
        state = page_state(url, shown)
        if state == "ready":
            if mode != "status":
                browser.prepare_course_timezone()
            print("已确认进入畅课，本页显示 %d 门课程。" % shown.get("courseCount", 0), flush=True)
            return 0
        if state != last:
            print(STATES[state], flush=True)
            last = state
        if mode == "status" or time.monotonic() >= deadline:
            return 3 if state == "rejected" else 2
        if state == "landing" and not opened_roster:
            browser.open_courses()
            opened_roster = True
        time.sleep(1)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("start", "status", "wait", "submit"), nargs="?", default="start",
                        help="打开登录入口、查看状态、等待课程页，或提交本人已填好的官方表单一次")
    parser.add_argument("--timeout", type=int, default=240, help="等待课程页的秒数（默认 240）")
    args = parser.parse_args()
    if args.timeout < 0:
        parser.error("等待时间不能为负数")
    try:
        return run(attach(args.mode == "start"), args.mode, args.timeout)
    except DriverError as exc:
        print(str(exc), file=sys.stderr)
        return 4


if __name__ == "__main__":
    sys.exit(main())
