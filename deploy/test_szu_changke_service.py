import json
import re
import shutil
import socket
import threading
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import szu_changke_service as svc


class Deadlines(unittest.TestCase):
    def test_personal_deadline_overrides_earlier_activity_time(self):
        course = {"externalCourseId": "71", "name": "合成课程"}
        url = svc.LMS + "/course/71/learning-activity#/3"
        personal = {("71", "3"): svc.parse_deadline("截止时间：2026.11.20 13:50")}
        a = svc.assignment(course, "同名作业", url, "活动时间\n结束于 2026.11.20 12:00", personal)
        self.assertEqual(a["deadlineAt"], 1795153800000)
        self.assertEqual(a["platformStatus"], "pending")
        self.assertEqual(a["sourceUrl"], url)
        other = svc.assignment(course, "同名作业", url.replace("#/3", "#/4"),
                               "活动时间\n2026.11.01 12:00 - 2026.11.20 13:50", personal)
        self.assertNotEqual(a["externalId"], other["externalId"])
        self.assertEqual(a["deadlineAt"], other["deadlineAt"])
        self.assertEqual(other["platformStatus"], "unknown")

    def test_precision_is_from_the_page(self):
        self.assertEqual(svc.parse_deadline("截止时间：2026.02.10")[1], "date")
        self.assertEqual(svc.parse_deadline("活动时间\n未设截止"), (None, "none"))
        for label in ["已结束", "作业要求\n请评析结束于 2026.11.20 的案例", "活动时间\n开始于 2026.11.20 12:00",
                      "截止时间：2026.02.30", "截止时间：2026.11.20 29:50"]:
            with self.subTest(label=label), self.assertRaises(svc.Incomplete):
                svc.parse_deadline(label)

    def test_only_canonical_original_urls_are_accepted(self):
        url = svc.LMS + "/course/012/learning-activity#/123"
        self.assertEqual(svc.activity_ids(url), ("012", "123"))
        for path in (url.replace("lms.szu.edu.cn", "lms.szu.edu.cn.evil.example"),
                     url.replace("https:", "http:"), url.replace("#/123", "#/abc"), url + "/extra"):
            with self.assertRaises(svc.Incomplete):
                svc.activity_ids(path)


class ManagedLogin(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.TemporaryDirectory()
        self.addCleanup(self.root.cleanup)
        self.directory = Path(self.root.name)
        self.service = svc.Service(self.directory)
        self.browser = Mock()
        self.attach = patch.object(svc, "managed_browser", return_value=self.browser)
        self.attach.start()
        self.addCleanup(self.attach.stop)
        self.browser.state.return_value = "sign_in"

    def sync(self, allow=True):
        return self.service.sync({"account": "fixture-student", "password": "fixture-password", "allowLogin": allow})

    def test_timeout_then_worker_restart_never_submits_again(self):
        self.browser.login.side_effect = svc.DriverError("timeout")
        with self.assertRaises(svc.DriverError):
            self.sync()
        self.service = svc.Service(self.directory)
        self.assertEqual(self.sync(), {"status": "needs_verification"})
        self.browser.login.assert_called_once()
        for f in self.directory.iterdir():
            if f.is_file():
                self.assertNotIn(b"fixture", f.read_bytes())

    def test_challenge_then_password_form_does_not_trigger_login(self):
        self.browser.state.return_value = "verify"
        self.assertEqual(self.sync(), {"status": "needs_verification"})
        self.browser.state.return_value = "sign_in"
        self.assertEqual(self.sync(), {"status": "needs_verification"})
        self.browser.login.assert_not_called()

    def test_rejection_survives_restart_and_passive_status(self):
        self.browser.state.return_value = "rejected"
        self.assertEqual(self.sync(), {"status": "credentials_rejected"})
        self.browser.state.return_value = "sign_in"
        self.service = svc.Service(self.directory)
        self.assertEqual(self.service.status(), {"status": "credentials_rejected"})
        self.assertEqual(self.sync(), {"status": "credentials_rejected"})
        self.browser.login.assert_not_called()
        self.browser.open_courses.assert_not_called()

    def test_passive_sync_and_account_switch(self):
        self.assertEqual(self.sync(False), {"status": "needs_verification"})
        self.assertEqual(self.service.sync({"account": "other", "password": "OtherPass"}), {"status": "unavailable"})
        self.browser.login.assert_not_called()

    def test_passive_mfa_confirmation_survives_restart_and_rearms_next_due_login(self):
        self.browser.state.return_value = "verify"
        self.assertEqual(self.sync(), {"status":"needs_verification"})
        self.browser.passive_state.return_value = "authenticated"
        self.assertEqual(self.service.status(), {"status":"ok"})
        self.browser.open_courses.assert_not_called()
        self.browser.scrape.assert_not_called()
        self.browser.login.assert_not_called()
        self.browser.park.assert_called_once_with()
        self.service = svc.Service(self.directory)
        self.browser.passive_state.return_value = "blank"
        self.assertEqual(self.service.status(), {"status":"ok"})
        self.browser.state.side_effect = ["blank", "sign_in", "ready"]
        self.browser.login.return_value = True
        self.browser.scrape.return_value = []
        with patch.object(svc.time, "sleep"):
            self.assertEqual(self.sync(), {"status":"ok","courses":[]})
        self.browser.login.assert_called_once()

    def test_retry_parking_after_confirmed_mfa_survives_blank_tab_and_worker_restart(self):
        self.browser.state.return_value = "verify"
        self.sync()
        self.browser.passive_state.return_value = "authenticated"
        self.browser.park.side_effect = svc.DriverError("uncertain parking")
        self.assertEqual(self.service.handle("/status",{}), {"status":"unavailable"})
        self.browser.park.side_effect = None
        self.service = svc.Service(self.directory)
        self.browser.passive_state.return_value = "blank"
        self.assertEqual(self.service.status(), {"status":"ok"})
        self.assertEqual(self.browser.park.call_count, 2)
        self.browser.open_courses.assert_not_called()
        self.browser.login.assert_not_called()

    def test_unrelated_pages_and_plain_cas_forms_do_not_complete_verification(self):
        self.browser.state.return_value = "verify"
        self.sync()
        for browser_state in ("other", "sign_in", "blank"):
            with self.subTest(browser_state=browser_state):
                self.browser.passive_state.return_value = browser_state
                self.assertNotEqual(self.service.status(), {"status":"ok"})
                self.assertEqual(self.service.load()["phase"], "verify")
        self.browser.park.assert_not_called()

    def test_completed_scrape_parks_and_next_scheduled_sync_starts_from_blank(self):
        self.browser.state.side_effect = ["blank", "ready", "blank", "ready"]
        self.browser.scrape.return_value = []
        self.assertEqual(self.sync(), {"status":"ok", "courses":[]})
        self.assertEqual(self.sync(), {"status":"ok", "courses":[]})
        self.assertEqual(self.browser.open_courses.call_count, 2)
        self.assertEqual(self.browser.park.call_count, 2)
        self.browser.login.assert_not_called()

    def test_failed_scrape_parks_but_auth_interrupt_keeps_its_page(self):
        self.browser.state.return_value = "ready"
        self.browser.scrape.side_effect = svc.Incomplete()
        with self.assertRaises(svc.Incomplete):
            self.sync()
        self.browser.park.assert_called_once_with(preserve_current=False)
        self.browser.park.reset_mock()
        self.browser.scrape.side_effect = svc.AuthInterrupted("verify")
        self.assertEqual(self.sync(), {"status":"needs_verification"})
        self.browser.park.assert_called_once_with(preserve_current=True)

    def test_cleanup_failure_blocks_success_and_another_login_across_restart(self):
        self.browser.state.return_value = "ready"
        self.browser.scrape.return_value = []
        self.browser.park.side_effect = svc.DriverError("close uncertain")
        body = {"account":"fixture-student", "password":"fixture-password"}
        self.assertEqual(self.service.handle("/sync",body), {"status":"unavailable"})
        self.service = svc.Service(self.directory)
        self.browser.state.return_value = "sign_in"
        self.assertEqual(self.service.handle("/sync",body), {"status":"unavailable"})
        self.browser.login.assert_not_called()

    def test_clear_only_after_browser_shutdown_and_no_unrelated_files_removed(self):
        self.sync(False)
        profile = self.directory / "profile"
        profile.mkdir(exist_ok=True)
        (profile / "session").write_text("redacted")
        sentinel = self.directory / "unrelated"
        sentinel.touch()
        with patch.object(svc, "stop_browser", side_effect=svc.DriverError("offline")):
            with self.assertRaises(svc.DriverError):
                self.service.reset()
        self.assertTrue(profile.exists())
        self.assertEqual(self.sync(), {"status": "unavailable"})
        with patch.object(svc, "stop_browser"):
            self.assertEqual(self.service.reset(), {"status": "ok"})
        self.assertFalse(profile.exists())
        self.assertTrue(sentinel.is_file())


class BrowserParking(unittest.TestCase):
    def browser_tabs(self, tabs, active):
        selected = [active]
        browser = svc.StudentBrowser("synthetic")
        def command(method, route, payload=None):
            if (method,route) == ("GET","/window"):
                return selected[0]
            if (method,route) == ("GET","/window/handles"):
                return list(tabs)
            if (method,route) == ("POST","/window"):
                selected[0] = payload["handle"]
                self.assertIn(selected[0], tabs)
            elif (method,route) == ("DELETE","/window"):
                del tabs[selected[0]]
            elif (method,route) == ("POST","/url"):
                self.assertEqual(payload, {"url":"about:blank"})
                tabs[selected[0]] = "blank"
            else:
                self.fail("Unexpected browser operation")
        browser.command = Mock(side_effect=command)
        browser.js = Mock(side_effect=lambda script: tabs[selected[0]])
        return browser, selected

    def test_closes_student_popups_and_parks_retained_window(self):
        tabs = {"main":"student","detail":"student","other":"other"}
        browser, selected = self.browser_tabs(tabs, "main")
        browser.park()
        self.assertEqual(tabs, {"main":"blank","other":"other"})
        self.assertEqual(selected, ["main"])

    def test_returns_to_original_human_verification_window_without_navigating(self):
        tabs = {"list":"student","mfa":"auth"}
        browser, selected = self.browser_tabs(tabs, "mfa")
        browser.park(preserve_current=True)
        self.assertEqual(tabs, {"mfa":"auth"})
        self.assertEqual(selected, ["mfa"])

    def test_authentication_redirect_during_cleanup_remains_visible(self):
        tabs = {"main":"auth"}
        browser, _ = self.browser_tabs(tabs, "main")
        browser.passive_state = Mock(return_value="verify")
        with self.assertRaises(svc.AuthInterrupted):
            browser.park()
        self.assertEqual(tabs, {"main":"auth"})


class LocalControl(unittest.TestCase):
    def test_unix_http_is_passive_and_does_not_queue_a_second_credential_submission(self):
        with tempfile.TemporaryDirectory() as temp:
            path = str(Path(temp)/"control.sock")
            service = svc.Service(Path(temp))
            with svc.Server(path,svc.Handler) as server:
                server.service = service
                thread = threading.Thread(target=server.serve_forever, daemon=True)
                thread.start()

                def post(route, body):
                    wire = json.dumps(body).encode()
                    with socket.socket(socket.AF_UNIX,socket.SOCK_STREAM) as client:
                        client.settimeout(2)
                        client.connect(path)
                        client.sendall(("POST "+route+" HTTP/1.0\r\nContent-Length: "+str(len(wire))+"\r\n\r\n").encode()+wire)
                        response = client.makefile("rb").read()
                    head, data = response.split(b"\r\n\r\n")
                    self.assertIn(b"Cache-Control: no-store", head)
                    return json.loads(data)

                try:
                    with patch.object(svc,"managed_browser") as attach:
                        self.assertEqual(post("/status",{}), {"status":"unavailable"})
                        self.assertEqual(post("/viewer",{}), {"status":"unavailable"})
                        with service.lock:
                            self.assertEqual(post("/sync",{"account":"fixture","password":"secret"}), {"status":"unavailable"})
                            self.assertEqual(post("/status",{}), {"status":"unavailable"})
                        attach.assert_not_called()
                finally:
                    server.shutdown()
                    thread.join()


class RenderedFixtures(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        candidates = [shutil.which("chromium"), shutil.which("google-chrome"),
                      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"]
        cls.chrome = next((path for path in candidates if path and Path(path).is_file()), None)
        if not cls.chrome:
            raise unittest.SkipTest("Chromium unavailable for synthetic DOM checks")

    def browser(self, fixture):
        scripts = {
            "login": svc.FILL_AND_SUBMIT, "home": svc.LMS_GUARD+svc.HOME,
            "roster": svc.LMS_GUARD+svc.ROSTER, "work": svc.LMS_GUARD+svc.HOMEWORK,
            "detail": svc.LMS_GUARD+svc.DETAIL_TIME, "filter": svc.LMS_GUARD+svc.FILTER,
            "passive": svc.PASSIVE_STATE,
        }
        harness = r"""
const sources = SCRIPTS;
const page = (script,url,...args) => new Function('location', 'return function(){'+sources[script]+'}')
    (new URL(url)).apply(window,args);
const lms='https://lms.szu.edu.cn', cas='https://authserver.szu.edu.cn/authserver/login';
const html = value => document.querySelector('main').innerHTML = value;
const outcomes = [];
try {FIXTURE} catch(e) {outcomes.push('exception: '+e.name+': '+e.message);}
document.querySelector('output').textContent=JSON.stringify(outcomes);
""".replace("SCRIPTS",json.dumps(scripts)).replace("FIXTURE",fixture)
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp)/"synthetic.html"
            path.write_text('<!doctype html><meta charset=utf-8><main></main><output></output><script>'+harness+'</script>')
            out = subprocess.run([self.chrome, "--headless", "--disable-background-networking", "--no-first-run",
                                  "--disable-sync", "--user-data-dir="+tmp+"/profile", "--dump-dom", path.as_uri()],
                                 capture_output=True, text=True, timeout=25, check=True)
        return json.loads(re.search(r'<output>([^<]*)</output>',out.stdout).group(1))

    def test_passive_verification_checks_student_navigation_without_reading_roster(self):
        outcomes = self.browser(r"""
const home=lms+'/user/index', roster=lms+'/user/courses';
html('<a href="'+lms+'/user/courses">课程</a>');
outcomes.push(page('passive',home));
document.querySelector('main').insertAdjacentHTML('beforeend','<a href="'+lms+'/user/settings">设置</a>');
outcomes.push(page('passive',home),page('passive','https://example.org/user/index'));
html('<button id=semester-select_ms>本学期</button><a href="'+lms+'/user/settings">设置</a>');
outcomes.push(page('passive',roster));
document.querySelector('main').insertAdjacentHTML('beforeend','<input type=password>');
outcomes.push(page('passive',roster));
html('<input id=username placeholder=学号><input id=password type=password placeholder=密码><button id=login_submit>登录</button>');
outcomes.push(page('passive',cas),page('passive',cas+'/other'),page('passive','about:blank'));
""")
        self.assertEqual(outcomes, ["other","authenticated","other","authenticated","verify","sign_in","waiting","blank"])

    def test_official_form_events_challenge_and_rejection(self):
        results = self.browser(r"""
html('<input id=username placeholder=学号><input id=password type=password placeholder=密码><button id=login_submit>登录</button><p id=notice></p>');
let clicks=0, inputs=0, changes=0;
document.querySelector('button').onclick=()=>clicks++;
document.oninput=()=>inputs++; document.onchange=()=>changes++;
for(const host of ['http://authserver.szu.edu.cn/authserver/login',cas+'/other','https://example.org/authserver/login']) {
    outcomes.push(page('login',host,'synthetic','synthetic-pass'));
}
outcomes.push(inputs);
document.querySelector('#notice').textContent='请输入短信验证码';
outcomes.push(page('login',cas,'synthetic','synthetic-pass'));
document.querySelector('#notice').textContent='用户名或密码错误';
outcomes.push(page('login',cas,'synthetic','synthetic-pass'));
document.querySelector('#notice').textContent='';
document.querySelector('#password').onchange=()=>document.querySelector('#notice').textContent='请完成滑块验证';
outcomes.push(page('login',cas,'synthetic','synthetic-pass'),clicks);
document.querySelector('#notice').textContent='';
document.querySelector('#password').onchange=null;
outcomes.push(page('login',cas,'synthetic','synthetic-pass'),clicks,inputs,changes);
""")
        self.assertEqual(results, [False,False,False,0,False,False,False,0,True,1,4,4])

    def test_home_roster_paging_and_complete_titles(self):
        results = self.browser(r"""
const h=lms+'/user/index', r=lms+'/user/courses', w=lms+'/course/21/homework';
outcomes.push(page('home',h));
const item = id => '<article><a href="'+lms+'/course/21/learning-activity#/'+id+'">同名作业</a><span>待提交</span><div>课程：合成</div><div>截止时间：2026.11.20 13:50</div></article>';
html(item(61)+item(62));
outcomes.push(page('home',h).rows);
document.querySelector('article div:last-child').remove();
outcomes.push(page('home',h));
html('<a href="'+lms+'/course/21/index">合成课</a><ul class=pagination><li class=active>1</li><li class=next><a href=#>下一页</a></li></ul>');
const first=page('roster',r);
outcomes.push(first.rows,first.next,first.page);
document.querySelector('.next').classList.add('disabled');
outcomes.push(page('roster',r).next);
html('<section class=homework-section><div class=list-item><a class=shorten-title title=长标题的全文>长标...</a></div></section>');
outcomes.push(page('work',w).rows);
html('<section class=homework-section>该课程还没有任何作业</section>');
outcomes.push(page('work',w).rows);
html('<section class=homework-section></section>');
outcomes.push(page('work',w));
""")
        u = svc.LMS
        self.assertEqual(results, [None,
            [{"url":u+"/course/21/learning-activity#/61", "deadline":"截止时间：2026.11.20 13:50"},
             {"url":u+"/course/21/learning-activity#/62", "deadline":"截止时间：2026.11.20 13:50"}], None,
            [{"externalCourseId":"21","name":"合成课","sourceUrl":u+"/course/21/index"}],
            True,1,False,["长标题的全文"],[],None])


if __name__ == "__main__":
    unittest.main()
