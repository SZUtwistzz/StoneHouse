#!/usr/bin/env python3
"""Private Unix-socket worker for the owner's Shenzhen University student browser."""

import fcntl
import hashlib
import hmac
import json
import os
import re
import shutil
import socketserver
import stat
import tempfile
import threading
import time
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler
from pathlib import Path
from urllib.parse import urlsplit

from szu_changke_login import Browser, COURSES, DriverError, FORM, SNAPSHOT, grid, page_state

LMS = "https://lms.szu.edu.cn"
SOCKET = Path("/run/stone-szu/control.sock")
STATE = Path("/state")
VNC_PASSWORD = Path("/run/secrets/szu_vnc_password")
BJ = timezone(timedelta(hours=8))


FAILURE_REASONS = frozenset({
    "busy",
    "browser_unavailable",
    "invalid_state",
    "page_timeout",
    "timezone_failed",
    "filter_failed",
    "roster_failed",
    "parking_failed",
    "scrape_failed",
})


class Incomplete(Exception):
    """The student UI has not confirmed the requested data."""

    def __init__(self, stage="scrape_failed"):
        super().__init__(stage)
        self.stage = stage if stage in FAILURE_REASONS else "scrape_failed"


class AuthInterrupted(Exception):
    def __init__(self, status):
        self.status = status


def result(status, reason=None):
    payload = {"status": status}
    if status == "unavailable" and reason in FAILURE_REASONS:
        payload["reason"] = reason
    return payload


# Credentials travel in local WebDriver arguments. The script returns one boolean.
CAS_GUARD = """
const official = () => window === window.top && location.origin === 'https://authserver.szu.edu.cn'
    && location.pathname === '/authserver/login';
if (!official()) return false;
"""
AUTH_SIGNALS = r"""
const blocked = /(?:请求|访问|操作)(?:过于|太)频繁|(?:429\s+Too Many Requests|403\s+Forbidden)|访问已被限制|账户(?:已被|已)锁定/i.test(text);
const extra = /滑动(?:以完成|验证)|请完成身份验证|请输入(?:手机|邮箱)验证码|请进行二次认证/.test(text)
    || [...document.querySelectorAll('input:not([type=hidden]),iframe')].some(el =>
       visible(el) && /captcha|smscode|dynamiccode|otp-code/i.test([el.id,el.name,el.title,el.placeholder,el.getAttribute('src')].join(' ')));
"""
FILL_AND_SUBMIT = CAS_GUARD + FORM + AUTH_SIGNALS + r"""
if (!form || challenge || extra || rejected || blocked || button.matches(':disabled,[aria-disabled=true]')) return false;
const safe = () => official() && [idField,passwordField,button].every(el => el.isConnected && visible(el))
    && [idField.form,passwordField.form,button.form].filter(Boolean).every(f =>
        new URL(f.action || location.href, location.href).origin === location.origin)
    && ![idField,passwordField].some(el => el.disabled || el.readOnly);
const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
for (const [el,value] of [[idField,arguments[0]],[passwordField,arguments[1]]]) {
    if (!safe()) return false;
    el.focus();
    if (!safe()) return false;
    setter.call(el, value);
    el.dispatchEvent(new InputEvent('input', {bubbles:true,inputType:'insertText'}));
    el.dispatchEvent(new KeyboardEvent('keyup', {bubbles:true}));
    el.dispatchEvent(new Event('change', {bubbles:true}));
    el.blur();
}
// Re-evaluate the form and challenge after the page's own input/change handlers ran.
const canSubmit = () => {
""" + FORM + AUTH_SIGNALS + r"""
    return form && !challenge && !extra && !blocked && !rejected && !button.matches(':disabled,[aria-disabled=true]');
};
if (!safe() || !canSubmit() || idField.value !== arguments[0] || passwordField.value !== arguments[1]) return false;
button.click();
return true;
"""

INSPECT = SNAPSHOT.replace("const links =", AUTH_SIGNALS + "\nconst links =").replace(
    "return {url, form, filled, challenge, rejected,", "return {url, form, challenge:challenge || extra, rejected, blocked,")
LMS_GUARD = r"""
if (location.origin !== 'https://lms.szu.edu.cn' || window !== window.top) return {interrupted:true};
const visible = el => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
const text = el => el?.innerText?.trim() || '';
if (/^(?:429(?: Too Many Requests)?|403 Forbidden|访问受限|访问被拒绝|访问过于频繁)[。！!]?$/im.test(text(document.body)))
    return {blocked:true};
const all = (selector, scope=document) => [...scope.querySelectorAll(selector)].filter(visible);
const busy = scope => all('[aria-busy=true],.loading-spinner,.loading-indicator', scope).length > 0;
"""
# Only rendered page controls, labels and anchors are read. Unknown/enabled paging
# with no identifiable next action is incomplete and cannot certify an empty page.
PAGER = r"""
function pagination(scope) {
    const wrappers = all('.pagination,.pager,.ui-pagination,.el-pagination,.ant-pagination,[class~="pagination-container"],[aria-label*="分页"]', scope);
    const links = wrappers.flatMap(w => all('a,button',w));
    const disabled = el => !!el?.closest(':disabled,.disabled,[aria-disabled=true]');
    const nextLabel = el => [text(el),el.title,el.getAttribute('aria-label')].some(s =>
        /^(?:下一页|下页|下一頁|next(?: page)?|›|»|❯|>)$/i.test((s||'').trim()));
    const next = links.find(el => el.closest('[rel=next],.next,.pagination-next,.page-next,.btn-next') || nextLabel(el));
    const active = wrappers.map(w => w.querySelector('.active,[aria-current=page],.current,.is-active')).find(Boolean);
    const page = /^\d+$/.test(text(active)) ? Number(text(active)) : null;
    const numbered = links.filter(el => /^\d+$/.test(text(el)));
    const later = numbered.find(el => page !== null && Number(text(el)) === page+1 && !disabled(el));
    const action = next && !disabled(next) ? next : later;
    const unknown = !action && !next && (numbered.length>1 && page===null || numbered.some(el=>page!==null && Number(text(el))>page));
    return {action, page, unknown, known:wrappers.length>0 && (!!next || numbered.length>0 || page!==null)};
}
"""
FILTER = r"""
const [id, wanted] = arguments;
const button = document.getElementById(id+'_ms'), select = document.getElementById(id);
if (!visible(button)) return null;
if (!wanted) return text(button) && !/^(?:全部|请选择|学年|学期)$/.test(text(button)) ? 'ok' : null;
const selected = select?.options ? [...select.options].filter(o=>o.selected).map(o=>o.textContent.trim()) : [];
if ((selected.length===1 && selected[0]===wanted) || (!selected.length && text(button)===wanted)) {
    if (button.getAttribute('aria-expanded')==='true' || button.classList.contains('ui-state-active')) button.click();
    return 'ok';
}
const menus = all('.ui-multiselect-menu,[role=listbox]').filter(m=>all('label,[role=option]',m).some(l=>text(l)===wanted));
if (!menus.length) {button.click(); return 'changing';}
if (menus.length!==1) return null;
const labels = all('label,[role=option]',menus[0]);
const checked = l => !!l.querySelector('input:checked') || l.getAttribute('aria-selected')==='true';
const target = labels.find(l=>text(l)===wanted);
if (!target) return null;
if (!checked(target)) {target.click(); return 'changing';}
const unwanted = labels.find(l=>l!==target && checked(l));
if (unwanted) {unwanted.click(); return 'changing';}
button.click();
return 'changing';
"""
ROSTER_PAGE = r"""
if (location.pathname.replace(/\/$/,'')!=='/user/courses') return null;
const courses = new Map();
for (const a of all('a[href]')) {
    const match = /^\/course\/(\d+)\/index\/?$/.exec(a.pathname);
    const name = (a.getAttribute('title') || text(a)).trim();
    if (a.origin===location.origin && match && name && !courses.has(match[1]))
        courses.set(match[1],{externalCourseId:match[1], name, sourceUrl:location.origin+a.pathname.replace(/\/$/,'')});
}
const empty = /^(?:暂无课程|暂无符合条件的课程|没有符合条件的课程|没有找到符合条件的课程)[。！!]?$/m.test(text(document.body));
"""
HOME_PAGE = r"""
if (location.pathname.replace(/\/$/,'')!=='/user/index') return null;
const ids = a => a.origin===location.origin && /^\/course\/\d+\/learning-activity\/?$/.test(a.pathname) && /^#\/\d+(?:\?.*)?$/.test(a.hash);
const anchors = all('a[href]').filter(ids);
const records = new Map();
let invalid=false;
for (const a of anchors) {
    let el = a;
    for (let depth=0; el && depth<9; depth++, el=el.parentElement) {
        const value=text(el);
        const distinct = new Set(all('a[href]',el).filter(ids).map(x=>x.pathname+x.hash));
        if (distinct.size>1) break;
        if (!value.includes('待提交') || !/课\s*程\s*[:：]/.test(value) || !/截止时间\s*[:：]/.test(value)) continue;
        if (distinct.size!==1 || (value.match(/截止时间\s*[:：]/g)||[]).length!==1) break;
        const rawDeadline = /截止时间\s*[:：]\s*([^\n]+)/.exec(value)?.[1].trim() || '';
        const stamp = /^\d{4}[./-]\d{1,2}[./-]\d{1,2}(?:[ \t]+\d{1,2}:\d{2}(?::\d{2})?)?/.exec(rawDeadline)?.[0] || rawDeadline;
        const deadline = '截止时间：'+stamp;
        const previous=records.get(a.pathname+a.hash);
        if (previous && previous.deadline!==deadline) invalid=true;
        records.set(a.pathname+a.hash,{url:a.href,deadline});
        break;
    }
}
const pendingLabels = all('body *').filter(el => !el.children.length && text(el)==='待提交');
// Walk all ancestors up to the card boundary (distinct activity links <= 1) because the
// activity anchor is a sibling of the metadata block containing 待提交 / 课程 / 截止时间.
const unparsed = invalid || pendingLabels.some(label => {
    let el=label;
    let sawCard=false;
    for (let i=0;el && i<9;i++,el=el.parentElement) {
        const value=text(el);
        if (!/课\s*程\s*[:：]/.test(value)) continue;
        const links=all('a[href]',el).filter(ids);
        if (new Set(links.map(a=>a.pathname+a.hash)).size>1) break;
        if (links.length) {
            if (links.some(a=>records.has(a.pathname+a.hash))) return false;
            sawCard=true;
        } else if (/截止时间\s*[:：]/.test(value)) {
            sawCard=true;
        }
    }
    return sawCard;
});
const empty = /^(?:暂无待办事项|暂无待办|没有待办事项|没有待办|暂无待提交作业|没有待提交的作业|当前没有待办(?:事项)?|暂无数据)[。！!]?$/m.test(text(document.body));
"""
WORK_PAGE = r"""
const section = document.querySelector('.homework-section');
if (!visible(section) || busy(section)) return null;
const titles = all('.list-item .shorten-title[title]', section);
const items = all('.list-item',section);
if (items.some(item => !titles.some(title => item.contains(title)))) return null;
const statusTokenRe = /(?:^|[\s:：·•|()（）【】\[\]/])(已提交|已交|队友已交|小组已交|小组成员已交|已补交|已批改|待批改|批改中|已评分|已互评|待互评|未提交|未交|待提交|尚未提交|暂未提交|暂无提交|未交作业)(?:$|[\s:：·•|()（）【】\[\]/])/;
const workRows = items.map(item => {
    const titleEl = titles.find(t => item.contains(t));
    const title = titleEl ? titleEl.title.trim() : '';
    const signals = [];
    for (const el of all('*', item)) {
        if (el === titleEl || titleEl?.contains(el) || el.contains(titleEl)) continue;
        if (el.closest('.operation')) continue;
        if ([...el.children].some(visible)) continue;
        const raw = text(el);
        if (!raw || raw.length > 80) continue;
        for (const line of raw.split(/\n/).map(x => x.trim()).filter(Boolean)) {
            if (line.length > 32 || /\d+\s*\/\s*\d+|共\s*\d+\s*人/.test(line)) continue;
            const match = statusTokenRe.exec(line);
            if (match && !signals.includes(match[1])) signals.push(match[1]);
        }
    }
    return {title, statusText: signals.join('\n').slice(0, 160)};
});
if (workRows.some(row=>!row.title)) return null;
const empty=text(section).split(/\n/).some(s=>/^该课程还没有任何作业[。！!]?$/.test(s.trim()));
"""
DETAIL_TIME = r"""
// Restrict the read to lines immediately following the activity-time label. Student
// instructions, descriptions, grades, and attachments do not enter the response.
const lines=text(document.body).split(/\n/).map(x=>x.trim()).filter(Boolean);
for (let i=0;i<lines.length;i++) {
    if (/^活动时间(?:\s*[:：]|\s*(?:结束于|开始于|\d{4})|$)/.test(lines[i])) {
        const values=lines.slice(i,i+5);
        return values.join('\n').slice(0,300);
    }
}
return null;
"""
DETAIL_META = r"""
// Read only the activity-time lines plus whitelisted submission-status tokens.
// Instructions, descriptions, grades, comments, and attachments never leave the page.
const lines=text(document.body).split(/\n/).map(x=>x.trim()).filter(Boolean);
const timeLineRe=/^(?:活动时间|结束于|开始于|结束时间|截止时间|未设截止(?:时间)?|无截止时间|不限时|\d{4}[./-]\d{1,2}[./-]\d{1,2}|[-—~～至])/;
let timeText=null;
for (let i=0;i<lines.length;i++) {
    if (/^活动时间(?:\s*[:：]|\s*(?:结束于|开始于|\d{4})|$)/.test(lines[i])) {
        const picked=[lines[i]];
        for (const nextLine of lines.slice(i+1, i+5)) {
            if (!timeLineRe.test(nextLine)) break;
            picked.push(nextLine);
        }
        timeText=picked.join('\n').slice(0,300);
        break;
    }
}
if (!timeText) return null;
const ignored='header,nav,.description,.assignment-description,.homework-description,.activity-description,.content-description,.rich-text,.ueditor,.ql-editor,.markdown-body,.attachments,.attachment-list,.completion-criterion';
const statusTokenRe=/(?:^|[\s:：·•|()（）【】\[\]/])(已提交|已交|队友已交|小组已交|小组成员已交|已补交|已批改|待批改|批改中|已评分|已互评|待互评|未提交|未交|待提交|尚未提交|暂未提交|暂无提交|未交作业)(?:$|[\s:：·•|()（）【】\[\]/])/;
const actionTokenRe=/^(重新提交|修改提交|查看提交|提交作业|去提交)$/;
const signals=[];
const push=token=>{ if (token && !signals.includes(token)) signals.push(token); };
for (const el of all('button,a,[role=button],[role=tab],[class*="status"],[class*="state"],[class*="badge"],[class*="tag"],[class*="submit"],span,div,p,li,dt,dd')) {
    if (el.closest(ignored)) continue;
    const tab=el.closest('[role=tab]');
    if (tab && tab.getAttribute('aria-selected')!=='true' && !tab.classList.contains('active')) continue;
    if ([...el.children].some(visible)) continue;
    const raw=text(el);
    if (!raw || raw.length>80) continue;
    const isAction=!!el.closest('button,a,[role=button]');
    for (const line of raw.split(/\n/).map(x=>x.trim()).filter(Boolean)) {
        if (line.length>32 || /\d+\s*\/\s*\d+|共\s*\d+\s*人/.test(line)) continue;
        const header=/^(?:提交状态|作业状态|我的提交|我的作业状态)\s*[:：]?\s*(.*)$/.exec(line);
        const candidate=header ? header[1].trim() : line;
        if (!candidate) continue;
        const sm=statusTokenRe.exec(candidate);
        if (sm && candidate.length<=24) { push(sm[1]); continue; }
        if (isAction) {
            const am=actionTokenRe.exec(candidate);
            if (am) push(am[1]);
        }
    }
}
return {timeText, statusText: signals.join('\n').slice(0,160)};
"""


def page_script(observe, rows, scope="document", fallback_limit=20, allow_unparsed=False):
    guard = "!rows.length && !empty || busy(document)"
    if not allow_unparsed:
        guard += " || typeof unparsed!=='undefined' && unparsed"
    return PAGER + observe + """
const pager=pagination(%s);
const rows=%s;
if (%s) return null;
if (arguments[0]==='next') {if (!pager.action) return null; pager.action.click(); return true;}
return {rows, page:pager.page, next:!!pager.action,
        uncertain:pager.unknown || (!pager.known && rows.length >= %d),
        unparsed:typeof unparsed!=='undefined' ? !!unparsed : false};
""" % (scope, rows, guard, fallback_limit)


ROSTER = page_script(ROSTER_PAGE, "[...courses.values()]")
HOME = page_script(HOME_PAGE, "[...records.values()]")
HOME_TOLERANT = page_script(HOME_PAGE, "[...records.values()]", allow_unparsed=True)
HOMEWORK = page_script(WORK_PAGE, "workRows")


def activity_ids(url):
    parts = urlsplit(url)
    course = re.fullmatch(r"/course/(\d+)/learning-activity/?", parts.path)
    activity = re.fullmatch(r"/(\d+)(?:\?[^#]*)?", parts.fragment)
    if parts.scheme != "https" or parts.netloc != "lms.szu.edu.cn" or not course or not activity:
        raise Incomplete()
    return course[1], activity[1]


STAMP = r"\d{4}[./-]\d{1,2}[./-]\d{1,2}(?:[ \t]+\d{1,2}:\d{2}(?::\d{2})?)?"


def parse_deadline(label):
    lines = [s.strip() for s in label.splitlines() if s.strip()]
    if not lines:
        raise Incomplete()
    if lines[0].startswith("活动时间"):
        content = re.sub(r"^活动时间\s*[:：]?\s*", "", lines[0])
        lines = ([content] if content else []) + lines[1:]
        # The rendered range can wrap before or after its separator.
        joined = " ".join(lines)
        span = re.match(r"^("+STAMP+r")\s*(?:-|—|~|～|至)\s*("+STAMP+r")(?=\s|$)", joined)
        if span:
            lines = ["结束于 " + span[2]]
        for i, line in enumerate(lines):
            if re.fullmatch(r"(未设截止(?:时间)?|无截止时间|不限时)", line):
                return None, "none"
            match = re.fullmatch(r"(?:结束于|结束时间|截止时间)\s*[:：]?\s*("+STAMP+r")", line)
            if not match:
                match = re.fullmatch(STAMP + r"\s*(?:-|—|~|～|至)\s*("+STAMP+r")", line)
            if not match and line in ("结束于", "结束时间", "截止时间") and i+1 < len(lines):
                match = re.fullmatch("("+STAMP+")", lines[i+1])
            if match:
                date = match[1]
                break
        else:
            raise Incomplete()
    else:
        match = re.fullmatch(r"截止时间\s*[:：]\s*("+STAMP+r")", lines[0])
        if not match:
            raise Incomplete()
        date = match[1]
    parts = list(map(int, re.findall(r"\d+", date)))
    try:
        value = datetime(*parts, tzinfo=BJ)
    except ValueError:
        raise Incomplete() from None
    return int(value.timestamp()*1000), "datetime" if len(parts)>3 else "date"


SUBMITTED_STATUS_TOKENS = frozenset({
    "已提交", "已交", "队友已交", "小组已交", "小组成员已交", "已补交", "已批改", "待批改", "批改中", "已评分",
    "已互评", "待互评", "重新提交", "修改提交", "查看提交",
})
PENDING_STATUS_TOKENS = frozenset({
    "未提交", "未交", "待提交", "尚未提交", "暂未提交", "暂无提交",
    "未交作业", "提交作业", "去提交",
})
STATUS_TOKEN_PATTERN = re.compile(
    "|".join(sorted(SUBMITTED_STATUS_TOKENS | PENDING_STATUS_TOKENS, key=len, reverse=True))
)


def classify_status_text(raw):
    if not raw or not isinstance(raw, str):
        return None
    found = set(STATUS_TOKEN_PATTERN.findall(raw))
    has_submitted = bool(found & SUBMITTED_STATUS_TOKENS)
    has_pending = bool(found & PENDING_STATUS_TOKENS)
    if has_submitted and not has_pending:
        return "submitted"
    if has_pending and not has_submitted:
        return "pending"
    return None


def parse_submission_status(list_status="", detail_status="", in_personal=False):
    detail_verdict = classify_status_text(detail_status)
    list_verdict = classify_status_text(list_status)
    if detail_verdict == "submitted":
        return "submitted"
    if in_personal:
        return "pending"
    if detail_verdict == "pending":
        return "pending"
    if list_verdict is not None:
        return list_verdict
    return "unknown"


def assignment(course, title, url, detail_label, personal, list_status="", detail_status=""):
    cid, aid = activity_ids(url)
    if cid != course["externalCourseId"]:
        raise Incomplete()
    pending = (cid, aid) in personal
    when, precision = personal[(cid, aid)] if pending else parse_deadline(detail_label or "")
    status = parse_submission_status(list_status=list_status, detail_status=detail_status, in_personal=pending)
    return {"externalId": cid+":"+aid, "externalCourseId": cid, "courseName": course["name"],
            "title": title, "description": "", "deadlineAt": when, "deadlinePrecision": precision,
            "platformStatus": status, "attachments": [],
            "sourceUrl": f"{LMS}/course/{cid}/learning-activity#/{aid}"}


def wait(read, timeout=20, stage="scrape_failed"):
    end = time.monotonic()+timeout
    while True:
        value = read()
        if value:
            return value
        if time.monotonic() >= end:
            raise Incomplete(stage)
        time.sleep(0.3)


# The passive verification check does not enumerate course links, assignments or
# the roster. Only the active page's origin, student navigation and auth UI count.
PASSIVE_STATE = r"""
if (window !== window.top) return 'other';
if (location.href === 'about:blank') return 'blank';
if (location.origin === 'https://lms.szu.edu.cn') {
    const visible = el => !!el && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden';
    if (!/^\/(?:user\/(?:index|courses)\/?$|course\/\d+\/)/.test(location.pathname)) return 'other';
    const alerts = [...document.querySelectorAll('[role=alert],[role=dialog],h1')].filter(visible)
        .map(el => el.innerText).join('\n');
    if (/访问被拒绝|访问受限|请求过于频繁|Too Many Requests|403 Forbidden/i.test(alerts)) return 'blocked';
    if (/验证码|多因子认证|双重认证|滑块验证/.test(alerts) ||
        [...document.querySelectorAll('input[type=password],#login_submit')].some(visible)) return 'verify';
    const localNavigation = path => [...document.querySelectorAll('a[href*="'+path+'"]')]
        .some(a => visible(a) && a.origin === location.origin && a.pathname === path);
    const roster = location.pathname.replace(/\/$/,'') === '/user/courses' &&
        visible(document.querySelector('#semester-select_ms'));
    return localNavigation('/user/settings') && (roster || localNavigation('/user/courses')) ? 'authenticated' : 'other';
}
if (!['https://authserver.szu.edu.cn','https://identity.szu.edu.cn'].includes(location.origin)) return 'other';
""" + FORM + AUTH_SIGNALS + """
if (blocked) return 'blocked';
if (rejected) return 'rejected';
if (challenge || extra) return 'verify';
if (form && location.origin==='https://authserver.szu.edu.cn' && location.pathname==='/authserver/login') return 'sign_in';
return 'waiting';
"""

PARK_KIND = """
if (location.href === 'about:blank') return 'blank';
if (['https://authserver.szu.edu.cn','https://identity.szu.edu.cn'].includes(location.origin)) return 'auth';
if (location.origin === 'https://lms.szu.edu.cn') {
    if (location.pathname.startsWith('/user/') || location.pathname.startsWith('/course/')) return 'student';
    return 'school';
}
return 'other';
"""


class StudentBrowser(Browser):
    def command(self, method, path, payload=None):
        return grid(method, self.path + path, payload)

    def js(self, script, *args):
        return self.command("POST", "/execute/sync", {"script": script, "args": args})

    def passive_state(self):
        return self.js(PASSIVE_STATE)

    def state(self):
        shown = self.js(INSPECT)
        url = shown["url"]
        if not (shown.get("studentUI") or shown.get("courseNav")):
            if shown.get("blocked"):
                return "blocked"
            if shown.get("rejected"):
                return "rejected"
            if shown.get("challenge"):
                return "verify"
        if url in ("about:", "data:"):
            return "blank"
        state = page_state(url, shown)
        if state == "landing" and not shown.get("courseNav"):
            return "loading"
        return state

    def login(self, account, password):
        return self.js(FILL_AND_SUBMIT, account, password)

    def read(self, script, *args):
        response = self.js(LMS_GUARD + script, *args)
        if isinstance(response, dict):
            if response.get("blocked"):
                raise AuthInterrupted("blocked")
            if response.get("interrupted"):
                here = self.state()
                if here == "blank":
                    return None
                raise AuthInterrupted(here)
        return response

    def go(self, url):
        if urlsplit(url).netloc != "lms.szu.edu.cn" or not url.startswith(LMS+"/"):
            raise Incomplete()
        self.command("POST", "/url", {"url": url})

    def park(self, preserve_current=False):
        current = self.command("GET", "/window")
        handles = self.command("GET", "/window/handles")
        if current not in handles:
            raise Incomplete("parking_failed")
        removed = set()
        try:
            for handle in handles:
                if handle == current:
                    continue
                self.command("POST", "/window", {"handle": handle})
                if self.js(PARK_KIND) == "student":
                    self.command("DELETE", "/window")
                    removed.add(handle)
        finally:
            if len(handles) > 1:
                self.command("POST", "/window", {"handle": current})
        if set(self.command("GET", "/window/handles")) != set(handles) - removed:
            raise Incomplete("parking_failed")
        if preserve_current:
            return
        kind = self.js(PARK_KIND)
        if kind == "blank":
            return
        if kind in ("auth", "school"):
            raise AuthInterrupted(self.passive_state())
        if kind != "student":
            raise Incomplete("parking_failed")
        # Do not keep the application's JavaScript or notification polling running
        # during the three-hour interval. The existing Chrome session stays alive.
        self.command("POST", "/url", {"url":"about:blank"})
        if self.js(PARK_KIND) != "blank":
            raise Incomplete("parking_failed")

    def filter_courses(self):
        for element, value in [("academic-year-select", None), ("semester-select", None),
                               ("course-status-select", "进行中"), ("course-role-select", "学生")]:
            wait(lambda: self.read(FILTER, element, value)=="ok", stage="filter_failed")
        # Let the page's filter onchange replace the grid before recording its first page.
        time.sleep(0.8)

    def page(self, script, previous=None, stage="scrape_failed", timeout=20):
        def read():
            page = self.read(script)
            if page and page["uncertain"]:
                raise Incomplete(stage)
            if page and (previous is None or (page["page"],page["rows"]) != (previous["page"],previous["rows"])):
                return page
        page = wait(read, timeout=timeout, stage=stage)
        return page

    def pages(self, script, stage="scrape_failed", timeout=20):
        previous = None
        seen = set()
        for _ in range(100):
            page = self.page(script, previous, stage=stage, timeout=timeout)
            key = json.dumps([page["page"], page["rows"]], ensure_ascii=False)
            if key in seen or previous is None and page["page"] not in (None,1):
                raise Incomplete(stage)
            seen.add(key)
            yield page
            if not page["next"]:
                return
            if not self.read(script, "next"):
                raise Incomplete(stage)
            previous = page
        raise Incomplete(stage)

    def scrape_home(self):
        personal = {}
        warnings = []
        partial = False
        try:
            self.go(LMS+"/user/index")
            for page in self.pages(HOME, stage="scrape_failed", timeout=14):
                for row in page["rows"]:
                    try:
                        ids = activity_ids(row["url"])
                        date = parse_deadline(row["deadline"])
                    except Incomplete:
                        partial = True
                        continue
                    if ids in personal and personal[ids] != date:
                        partial = True
                        continue
                    personal[ids] = date
        except Incomplete:
            # Fallback to tolerant home-page read so unparsed non-homework cards or
            # unrecognized empty-state copy never abort per-course assignment scraping.
            try:
                page = self.read(HOME_TOLERANT)
                if page and isinstance(page.get("rows"), list):
                    for row in page["rows"]:
                        try:
                            ids = activity_ids(row["url"])
                            date = parse_deadline(row["deadline"])
                        except Incomplete:
                            partial = True
                            continue
                        if ids not in personal:
                            personal[ids] = date
                    warnings.append("home_todos_partial" if (page.get("unparsed") or page.get("uncertain") or page.get("next") or partial) else "home_todos_unavailable")
                else:
                    warnings.append("home_todos_unavailable")
            except (Incomplete, DriverError):
                warnings.append("home_todos_unavailable")
        except DriverError:
            here = self.state()
            if here not in ("landing", "ready", "loading"):
                raise AuthInterrupted(here) from None
            warnings.append("home_todos_unavailable")
        else:
            if partial:
                warnings.append("home_todos_partial")
        return personal, warnings

    def scrape_course(self, course, personal, warnings=None):
        cid = course["externalCourseId"]
        self.go(course["sourceUrl"])
        nav = """
const menu = all('a,button,[role=link]').find(el=>text(el)==='作业' &&
    (!el.href || el.origin===location.origin || el.getAttribute('href')==='#' || el.getAttribute('href')?.startsWith('javascript:')));
if (!menu) return null;
menu.click(); return true;
"""
        wait(lambda: self.read(nav))
        rows = []
        seen = set()
        for index, page in enumerate(self.pages(HOMEWORK)):
            expected_titles = [row["title"] for row in page["rows"]]
            for pos, row in enumerate(page["rows"]):
                name = row["title"]
                list_status = row.get("statusText", "")
                # Never use a title as the ID. Open the exact row, including duplicate titles.
                old_handle = self.command("GET", "/window")
                old_handles = set(self.command("GET", "/window/handles"))
                click = WORK_PAGE + """
if (workRows.length!==arguments[0].length || workRows.some((r,i)=>r.title!==arguments[0][i])) return null;
titles[arguments[1]].click(); return true;
"""
                if not self.read(click, expected_titles, pos):
                    raise Incomplete()
                switched = False

                def detail():
                    nonlocal switched
                    new = set(self.command("GET", "/window/handles"))-old_handles
                    if new and not switched:
                        if len(new)!=1:
                            raise Incomplete()
                        self.command("POST", "/window", {"handle": new.pop()})
                        switched = True
                    url = self.read("return location.href")
                    if not url:
                        return None
                    try:
                        ids = activity_ids(url)
                    except Incomplete:
                        return None
                    if ids[0] != cid:
                        raise Incomplete()
                    return url
                interrupted = False
                try:
                    url = wait(detail)
                    ids = activity_ids(url)
                    if ids in seen:
                        raise Incomplete()
                    if ids in personal:
                        label, detail_status = "", ""
                    else:
                        meta = wait(lambda: self.read(DETAIL_META))
                        label = meta["timeText"]
                        detail_status = meta.get("statusText", "")
                    rows.append(assignment(course, name, url, label, personal, list_status=list_status, detail_status=detail_status))
                    seen.add(ids)
                except AuthInterrupted:
                    interrupted = True
                    raise
                finally:
                    if switched and not interrupted:
                        self.command("DELETE", "/window")
                        self.command("POST", "/window", {"handle": old_handle})
                if not switched:
                    self.command("POST", "/back", {})
                returned = self.page(HOMEWORK)
                # Some course lists reset pagination when the detail closes.
                if (returned["page"], returned["rows"]) != (page["page"], page["rows"]):
                    if returned["page"] not in (1,None):
                        raise Incomplete()
                    for _ in range(index):
                        if not self.read(HOMEWORK, "next"):
                            raise Incomplete()
                        returned = self.page(HOMEWORK, returned)
                    if (returned["page"],returned["rows"]) != (page["page"],page["rows"]):
                        raise Incomplete()
        if warnings is not None and any(key[0]==cid and key not in seen for key in personal):
            if "home_extra_activity" not in warnings:
                warnings.append("home_extra_activity")
        return rows

    def scrape(self):
        try:
            self.prepare_course_timezone()
        except DriverError as exc:
            raise Incomplete("timezone_failed") from exc
        self.filter_courses()
        courses = [c for page in self.pages(ROSTER, stage="roster_failed") for c in page["rows"]]
        if len({c["externalCourseId"] for c in courses}) != len(courses):
            raise Incomplete("roster_failed")
        if not courses:
            return [], []
        personal, warnings = self.scrape_home()
        for course in courses:
            course["assignments"] = None
            for attempt in range(2):
                try:
                    course["assignments"] = self.scrape_course(course, personal, warnings)
                    break
                except Incomplete:
                    if attempt == 0:
                        here = self.state()
                        if here not in ("landing", "ready", "loading"):
                            raise AuthInterrupted(here) from None
                        continue
                    course["assignments"] = None
                except DriverError:
                    here = self.state()
                    if here not in ("landing","ready"):
                        raise AuthInterrupted(here) from None
                    course["assignments"] = None
                    break
        return courses, warnings


def sessions():
    nodes = grid("GET", "/status")["nodes"]
    if not nodes:
        raise DriverError("Grid unavailable")
    return [slot["session"] for node in nodes for slot in node["slots"] if slot.get("session")]


def clear_stale_locks(profile):
    if not profile.exists() or not profile_idle(profile):
        return
    for name in ("SingletonLock", "SingletonSocket", "SingletonCookie"):
        target = profile / name
        if target.is_symlink() or target.exists():
            try:
                target.unlink()
            except OSError:
                pass


def managed_browser(profile, create=True):
    live = sessions()
    if live:
        if len(live)!=1 or live[0].get("capabilities", {}).get("chrome", {}).get("userDataDir") != str(profile):
            raise DriverError("Unexpected Grid session")
        browser = StudentBrowser(live[0]["sessionId"])
        if not create:
            return browser
        try:
            browser.command("GET", "/window")
            return browser
        except DriverError:
            # Stale/expired Grid sessions can linger briefly around the 24h timeout.
            try:
                browser.command("DELETE", "")
            except DriverError:
                pass
            wait(lambda: not sessions(), timeout=8, stage="browser_unavailable")
            wait(lambda: profile_idle(profile), timeout=8, stage="browser_unavailable")
    if not create:
        return None
    profile.mkdir(mode=0o700, exist_ok=True)
    if not profile_idle(profile):
        raise DriverError("Browser profile is busy")
    clear_stale_locks(profile)
    chrome = {"args": ["--user-data-dir="+str(profile), "--lang=zh-CN", "--disable-sync",
                       "--disable-breakpad", "--disable-crash-reporter", "--disable-extensions",
                       "--no-first-run", "--no-default-browser-check"],
              "prefs": {"credentials_enable_service": False, "profile.password_manager_enabled": False,
                        "autofill.profile_enabled": False, "autofill.credit_card_enabled": False,
                        "download.prompt_for_download": True, "download.default_directory": str(profile/"Downloads"),
                        "profile.default_content_setting_values.automatic_downloads": 2}}
    opts = {"browserName": "chrome", "pageLoadStrategy": "eager", "goog:chromeOptions": chrome,
            "unhandledPromptBehavior":"ignore", "timeouts": {"pageLoad": 30000, "script": 10000}}
    session = grid("POST", "/session", {"capabilities": {"alwaysMatch": opts}})
    browser = StudentBrowser(session["sessionId"])
    if session.get("capabilities", {}).get("chrome", {}).get("userDataDir") != str(profile):
        browser.command("DELETE", "")
        raise DriverError("Profile not confirmed")
    browser.command("POST", "/goog/cdp/execute", {"cmd": "Browser.setDownloadBehavior", "params": {"behavior":"deny"}})
    return browser


def stop_browser(profile):
    browser = managed_browser(profile, create=False)
    if browser:
        browser.command("DELETE", "")
    wait(lambda: not sessions(), timeout=8)
    # A failed/expired Grid session can leave its browser alive. Only erase the
    # profile after the OS confirms that no process has this exact data directory.
    wait(lambda: profile_idle(profile), timeout=8)


def profile_idle(profile):
    for file in Path("/proc").glob("[0-9]*/cmdline"):
        try:
            arguments = file.read_bytes().split(b"\0")
        except (FileNotFoundError, PermissionError, ProcessLookupError):
            continue
        if os.fsencode("--user-data-dir="+str(profile)) in arguments:
            return False
    return True


def persist(file, state):
    with tempfile.NamedTemporaryFile(mode="w", encoding="ascii", dir=file.parent,
                                     prefix=".szu-state-", delete=False) as temp:
        try:
            json.dump(state,temp)
            temp.flush()
            os.fsync(temp.fileno())
            os.replace(temp.name, file)
            sync_directory(file.parent)
        finally:
            Path(temp.name).unlink(missing_ok=True)


def sync_directory(path):
    fd = os.open(path,os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


class Service:
    def __init__(self, root):
        self.root = root
        self.profile = root/"profile"
        self.file = root/"managed-state.json"
        self.lock = threading.Lock()

    def load(self):
        if not self.file.exists():
            return None
        with self.file.open() as f:
            state = json.load(f)
        if state.get("phase") not in ("idle", "attempt", "verify", "rejected", "blocked", "reset", "cleanup",
                                      "verify_parking", "verified"):
            raise Incomplete()
        return state

    def phase(self, state, name):
        if state["phase"] != name:
            state["phase"] = name
            persist(self.file, state)

    def bind(self, account):
        state = self.load()
        if not state:
            # An unbound profile may belong to a different enrollment.
            if self.profile.exists():
                raise Incomplete()
            salt = os.urandom(16).hex()
            state = {"phase":"idle", "salt":salt, "owner":self.owner(account, salt)}
            persist(self.file,state)
        return state if state["phase"] != "reset" and hmac.compare_digest(state["owner"], self.owner(account,state["salt"])) else None

    @staticmethod
    def owner(account, salt):
        return hashlib.pbkdf2_hmac("sha256", account.encode(), bytes.fromhex(salt),100000).hex()

    def halt(self, state, outcome):
        if outcome in ("rejected","blocked"):
            self.phase(state,outcome)
        elif outcome in ("verify","sign_in","waiting"):
            self.phase(state,"verify")
        else:
            return result("unavailable")
        return result("credentials_rejected" if outcome=="rejected" else "needs_verification")

    def status(self):
        state = self.load()
        if not state or state["phase"] in ("reset", "cleanup"):
            return result("unavailable")
        if state["phase"]=="rejected":
            return result("credentials_rejected")
        if state["phase"]=="blocked":
            return result("needs_verification")
        browser = managed_browser(self.profile, create=False)
        phase = state["phase"]
        if not browser:
            if phase in ("verify_parking", "verified") and profile_idle(self.profile):
                self.phase(state, "verified")
                return result("ok")
            return result("needs_verification" if phase in ("attempt","verify") else "unavailable")
        return self.inspect_verification(browser, state)

    def inspect_verification(self, browser, state):
        here = browser.passive_state()
        phase = state["phase"]
        if phase == "verified" and here == "blank":
            return result("ok")
        if here == "authenticated" or (phase == "verify_parking" and here == "blank"):
            if phase != "idle":
                # Persist the positive observation before parking, then acknowledge
                # it until a scheduled sync consumes it. Losing an HTTP response or
                # restarting in between cannot lose a successful verification.
                self.phase(state, "verify_parking")
                try:
                    browser.park()
                except AuthInterrupted as e:
                    return self.halt(state, e.status)
                self.phase(state, "verified")
            return result("ok")
        if here in ("verify","rejected","blocked"):
            return self.halt(state,here)
        if here in ("sign_in","waiting") or here == "blank" and phase in ("attempt","verify"):
            return result("needs_verification")
        return result("unavailable")

    def viewer(self):
        state = self.load()
        if not state or state["phase"] not in ("attempt","verify"):
            return result("unavailable")
        browser = managed_browser(self.profile, create=False)
        if not browser:
            return result("unavailable")
        url, shown = browser.snapshot()
        if urlsplit(url).netloc not in ("authserver.szu.edu.cn","identity.szu.edu.cn") or urlsplit(url).scheme!="https":
            return result("unavailable")
        if shown.get("rejected") or browser.state() in ("blocked","rejected"):
            return result("unavailable")
        password = VNC_PASSWORD.read_text().rstrip("\r\n")
        return {"password": password} if password else result("unavailable")

    def sync(self, body):
        account, password = body.get("account"), body.get("password")
        allow = body.get("allowLogin",True)
        if not all(isinstance(s,str) and s and len(s)<=4096 for s in (account,password)) or not isinstance(allow,bool):
            return result("unavailable", "invalid_state")
        state = self.bind(account)
        if not state:
            return result("unavailable", "invalid_state")
        if state["phase"] in ("rejected","blocked"):
            return self.halt(state,state["phase"])
        browser = managed_browser(self.profile)
        if state["phase"] == "verify_parking":
            verification = self.inspect_verification(browser, state)
            if verification["status"] != "ok":
                return verification
        if state["phase"] == "verified":
            self.phase(state, "idle")
        if state["phase"] == "cleanup":
            try:
                browser.park()
            except AuthInterrupted as e:
                return self.halt(state, e.status)
            self.phase(state, "idle")
        here = browser.state()
        if here in ("blank","ready","landing") or here=="waiting" and state["phase"]=="idle":
            browser.open_courses()
        elif here in ("rejected","blocked","verify"):
            return self.halt(state,here)

        tried = False
        opened_landing = False
        end = time.monotonic()+30
        while time.monotonic() < end:
            here = browser.state()
            if here=="ready":
                self.phase(state, "cleanup")
                try:
                    return self.read_and_park(browser, state)
                except AuthInterrupted as e:
                    return self.halt(state, e.status)
            if here in ("verify","rejected","blocked"):
                return self.halt(state,here)
            if here=="landing" and not opened_landing:
                browser.open_courses()
                opened_landing = True
            if here=="sign_in" and not tried:
                if state["phase"]!="idle" or not allow:
                    return self.halt(state,"verify")
                # This write is durable before the password reaches WebDriver. A
                # timed-out submission remains ambiguous even if the service restarts.
                self.phase(state,"attempt")
                tried = True
                if not browser.login(account,password):
                    return self.halt(state,"verify")
                end = time.monotonic()+30
            time.sleep(0.35)
        return self.halt(state,"verify") if tried or state["phase"] in ("attempt","verify") else result("unavailable", "page_timeout")

    def read_and_park(self, browser, state):
        preserve_current = False
        try:
            scraped = browser.scrape()
            if isinstance(scraped, tuple) and len(scraped) == 2:
                courses, warnings = scraped
            else:
                courses, warnings = scraped, []
            payload = {"status": "ok", "courses": courses}
            if warnings:
                payload["warnings"] = warnings
            return payload
        except AuthInterrupted as e:
            preserve_current = True
            return self.halt(state, e.status)
        finally:
            browser.park(preserve_current=preserve_current)
            if state["phase"] == "cleanup":
                self.phase(state, "idle")

    def reset(self):
        state = self.load() or {"phase":"idle"}
        self.phase(state,"reset")
        stop_browser(self.profile)
        if self.profile.is_symlink():
            raise Incomplete()
        if self.profile.exists():
            shutil.rmtree(self.profile)
        for file in self.root.glob(".szu-state-*"):
            file.unlink()
        self.file.unlink(missing_ok=True)
        sync_directory(self.root)
        return result("ok")

    def handle(self, path, payload):
        # No queue of old credentials or delayed logins after a client times out.
        if not self.lock.acquire(blocking=False):
            return result("unavailable", "busy")
        try:
            if path == "/sync":
                return self.sync(payload)
            if payload:
                return result("unavailable", "invalid_state")
            if path == "/reset":
                return self.reset()
            if path == "/status":
                return self.status()
            return self.viewer()
        except Incomplete as exc:
            return result("unavailable", exc.stage)
        except DriverError:
            return result("unavailable", "browser_unavailable")
        except (OSError, ValueError, KeyError, TypeError):
            return result("unavailable", "scrape_failed")
        finally:
            self.lock.release()


class Handler(BaseHTTPRequestHandler):
    # The base logger writes request strings to stderr. Keep request and response
    # logging entirely off on this credential-carrying private socket.
    def log_message(self, format, *args):
        pass

    def do_POST(self):
        status, answer = 400, result("unavailable")
        try:
            if self.path not in ("/sync","/status","/reset","/viewer"):
                status = 404
            else:
                size = int(self.headers.get("Content-Length","-1"))
                if 0 < size <= 65536 and not self.headers.get("Transfer-Encoding"):
                    payload = json.loads(self.rfile.read(size))
                    if isinstance(payload,dict):
                        status, answer = 200, self.server.service.handle(self.path,payload)
        except (OSError, ValueError, TypeError, RecursionError):
            pass
        data = json.dumps(answer, ensure_ascii=False, separators=(",",":")).encode()
        self.send_response(status)
        self.send_header("Content-Type","application/json; charset=utf-8")
        self.send_header("Cache-Control","no-store")
        self.send_header("Content-Length",str(len(data)))
        self.end_headers()
        self.wfile.write(data)


class Server(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    daemon_threads = True

    def get_request(self):
        client, address = super().get_request()
        client.settimeout(10)
        return client,address

    def handle_error(self, request, client_address):
        # Broken clients and unexpected handler errors must not disclose data.
        pass


def serve():
    os.umask(0o077)
    STATE.mkdir(mode=0o700,exist_ok=True)
    lock_fd = os.open(STATE/".worker.lock", os.O_CREAT|os.O_RDWR|os.O_NOFOLLOW,0o600)
    try:
        fcntl.flock(lock_fd, fcntl.LOCK_EX|fcntl.LOCK_NB)
        if SOCKET.exists():
            info = SOCKET.lstat()
            if not stat.S_ISSOCK(info.st_mode) or info.st_uid != os.getuid():
                raise RuntimeError("Unexpected control path")
            SOCKET.unlink()
        with Server(str(SOCKET), Handler) as server:
            if os.environ.get("SZU_SOCKET_GID"):
                os.chown(SOCKET, -1, int(os.environ["SZU_SOCKET_GID"]))
            os.chmod(SOCKET,0o660)
            server.service = Service(STATE)
            try:
                server.serve_forever()
            finally:
                SOCKET.unlink(missing_ok=True)
    finally:
        os.close(lock_fd)


if __name__=="__main__":
    serve()
