import json
import re
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import szu_changke_login as login


class SchoolLoginTests(unittest.TestCase):
    def test_student_login_form_is_pending_even_when_it_has_loaded(self):
        self.assertEqual(login.page_state(login.CAS, {"form": True}), "sign_in")

    def test_only_a_rendered_authenticated_roster_finishes_login(self):
        self.assertEqual(login.page_state(login.COURSES, {}), "loading")
        self.assertEqual(login.page_state(login.COURSES, {"courseCount": 9}), "loading")
        self.assertEqual(login.page_state(login.COURSES, {"studentUI": True, "courseCount": 9}), "ready")
        self.assertEqual(login.page_state(login.COURSES, {"studentUI": True, "empty": True}), "ready")
        self.assertEqual(login.page_state(login.COURSES, {"studentUI": True}), "loading")

    def test_mfa_and_school_errors_take_precedence_over_the_login_form(self):
        self.assertEqual(login.page_state(login.CAS, {"challenge": True, "form": True}), "verify")
        self.assertEqual(login.page_state(login.CAS, {"rejected": True, "form": True}), "rejected")

    def test_wait_follows_interactive_recovery_without_submitting_again(self):
        browser = Mock()
        browser.snapshot.side_effect = [(login.CAS, {"form": True}),
                                        (login.CAS, {"rejected": True}),
                                        (login.COURSES, {"studentUI": True, "courseCount": 9})]
        with patch.object(login.time, "sleep"), patch("builtins.print"):
            self.assertEqual(login.run(browser, "wait", 30), 0)
        browser.submit_form.assert_not_called()

    def test_ready_workflow_sets_the_school_timezone_but_status_stays_read_only(self):
        for mode in ("start", "wait", "submit", "status"):
            with self.subTest(mode=mode), patch("builtins.print"):
                browser = Mock()
                browser.snapshot.return_value = (login.COURSES, {"studentUI": True, "courseCount": 9})
                self.assertEqual(login.run(browser, mode, 0), 0)
                self.assertEqual(browser.prepare_course_timezone.call_count, int(mode != "status"))

    def test_only_the_exact_school_login_page_can_submit(self):
        for url in ("http://authserver.szu.edu.cn/authserver/login",
                    "https://authserver.szu.edu.cn.example.org/authserver/login",
                    "https://authserver.szu.edu.cn:444/authserver/login",
                    "https://authserver.szu.edu.cn/another-page", login.COURSES):
            with self.subTest(url=url):
                browser = Mock()
                browser.snapshot.return_value = (url, {"form": True, "filled": True})
                self.assertFalse(login.submit_once(browser))
                browser.submit_form.assert_not_called()

    def test_an_incomplete_form_or_challenge_never_submits(self):
        for fields in ({"form": True}, {"form": True, "filled": True, "challenge": True}):
            browser = Mock()
            browser.snapshot.return_value = (login.CAS, fields)
            self.assertFalse(login.submit_once(browser))
            browser.submit_form.assert_not_called()

    def test_filled_official_form_can_be_submitted_once_without_reading_credentials(self):
        browser = Mock()
        browser.snapshot.return_value = (login.CAS + "?service=example", {"form": True, "filled": True})
        browser.submit_form.return_value = True
        self.assertTrue(login.submit_once(browser))
        browser.submit_form.assert_called_once_with()

    def test_rendered_form_allows_one_click_and_preserves_human_verification(self):
        candidates = [shutil.which("chromium"), shutil.which("google-chrome"),
                      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"]
        chrome = next((p for p in candidates if p and Path(p).is_file()), None)
        if not chrome:
            self.skipTest("本机没有用于脱敏表单测试的 Chromium 或 Chrome")
        fixture = """<!doctype html><meta charset=utf-8>
            <input id=username placeholder=学号><input type=password id=password placeholder=密码>
            <a id=login_submit href=#>登录</a><p id=notice></p><output id=result></output>
            <script>
            const submit = new Function('location', SOURCE);
            const school = new URL('https://authserver.szu.edu.cn/authserver/login');
            let clicks = 0;
            document.querySelector('a').onclick = e => {e.preventDefault(); clicks++;};
            const outcomes = [submit(school)];
            document.querySelector('#username').value = 'fixture-student';
            document.querySelector('#password').value = 'fixture-password';
            outcomes.push(submit(new URL('https://example.org/authserver/login')));
            document.querySelector('#notice').textContent = '请输入短信验证码';
            outcomes.push(submit(school));
            document.querySelector('#notice').textContent = '';
            outcomes.push(submit(school), submit(school), clicks);
            document.querySelector('output').textContent = JSON.stringify(outcomes);
            </script>""".replace("SOURCE", json.dumps(login.SUBMIT))
        with tempfile.TemporaryDirectory() as temp:
            page = Path(temp) / "form.html"
            page.write_text(fixture, encoding="utf-8")
            done = subprocess.run([chrome, "--headless", "--disable-background-networking", "--no-first-run",
                                   "--disable-sync", "--user-data-dir=" + temp + "/profile",
                                   "--dump-dom", page.as_uri()],
                                  capture_output=True, text=True, timeout=25, check=True)
        results = re.search(r'<output id="result">(\[[^<]+\])</output>', done.stdout)
        self.assertIsNotNone(results)
        self.assertEqual(json.loads(results.group(1)), [False, False, False, True, False, 1])


if __name__ == "__main__":
    unittest.main()
