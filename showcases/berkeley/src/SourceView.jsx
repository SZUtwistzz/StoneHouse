import React, { useEffect, useState } from "react";
import { ArrowSquareOut, Code } from "@phosphor-icons/react";
import { githubLink, locationFor } from "./catalog.js";
import { sourceVersions, openingSources } from "./source-versions.js";

const sourceRequests = new Map();
export function fetchCourseSource(key) {
  if (!sourceRequests.has(key)) {
    const req = fetch("/projects/course-assets/source/" + key + ".json?v=" + sourceVersions[key])
      .then((r) => {
        if (!r.ok) throw new Error("源码片段加载失败");
        return r.json();
      })
      .catch((error) => {
        sourceRequests.delete(key);
        throw error;
      });
    sourceRequests.set(key, req);
  }
  return sourceRequests.get(key);
}
const tokenPattern =
  /(\/\/.*$|#.*$|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b(?:return|if|elif|else|while|for|in|def|class|int|double|float|public|private|new|void|true|false|True|False|None|null|const|static|boolean|String|assert|or|and|from|import|range|let|define|cond)\b|\b\d+(?:\.\d+)?\b)/g;

function Syntax({ text }) {
  return text.split(tokenPattern).map((s, i) => {
    let category = "";
    if (s.startsWith("//") || s.startsWith("#")) category = "comment";
    else if (/^["']/.test(s)) category = "literal";
    else if (i % 2) category = /^\d/.test(s) ? "number" : "keyword";
    return (
      <span key={i} className={category || undefined}>
        {s}
      </span>
    );
  });
}

export function Related({ courseKey, course, question, onChoose }) {
  const items = Array.isArray(question.related)
    ? question.related
    : question.related
      ? [question.related]
      : [];
  if (!items.length) return null;
  return (
    <div className="related">
      {items.map((item, i) => {
        if (item.assignment)
          return (
            <a
              key={i}
              href={locationFor(courseKey, item.assignment, item.exercise)}
              onClick={(e) => {
                if (!e.metaKey && !e.ctrlKey) {
                  e.preventDefault();
                  onChoose(item.assignment, item.exercise);
                }
              }}
            >
              {item.label}
            </a>
          );
        const url =
          item.url ||
          item.href ||
          (item.path && githubLink(course, item.path, item.start, item.end, item.revision));
        return (
          url && (
            <a key={i} href={url} target="_blank" rel="noreferrer">
              {item.label || "参考源码"} <ArrowSquareOut size={13} />
            </a>
          )
        );
      })}
    </div>
  );
}

export default function SourceView({ courseKey, course, question, step, initialLines, onSource }) {
  const [expandedRange, setExpandedRange] = useState(null);
  const [source, setSource] = useState(null),
    [failed, setFailed] = useState(false),
    [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setSource(null);
    setFailed(false);
    fetchCourseSource(courseKey)
      .then((data) => {
        if (active) {
          setSource(data);
          onSource?.(data);
        }
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [courseKey, retry, onSource]);
  const path = typeof step?.path === "string" ? step.path : question.path;
  const range = step?.lines ||
    initialLines || [question.start, Math.min(question.end, question.start + 2)];
  const first = range?.[0] || 1,
    end = range?.[1] || first;
  const revision = step?.revision || question.revision || course.revision;
  const opener = openingSources[courseKey];
  const preview =
    revision === course.revision && opener?.path === path && first >= opener.first && end <= opener.end
      ? "\n".repeat(opener.first - 1) + opener.snippet
      : undefined;
  const raw = source?.[revision === course.revision ? path : revision + "@" + path] ?? preview;
  const lines = typeof raw === "string" ? raw.split(/\r?\n/) : [];
  const length = raw ? lines.length : 0;
  const focused = Boolean(initialLines) && !step;
  const startAt = focused ? first : Math.max(1, Math.min(first - 1, length - 3));
  const until = focused ? Math.min(length, end) : Math.min(length, Math.max(first + 2, end + 1));
  const rangeKey = [revision, path, first, end].join("/");
  const rendered = [];
  for (let i = startAt; i <= until; i++) {
    if (end - first > 6 && expandedRange !== rangeKey && i >= first + 2 && i < end - 1) {
      if (i === first + 2) rendered.push({ number: i, skipped: end - first - 3 });
      continue;
    }
    const code = lines[i - 1];
    if (
      question.status === "ready" &&
      (/^\s*(?:#\s*(?:BEGIN|END)\b|["']\*\*\* YOUR CODE HERE \*\*\*["']\s*$)/.test(code) ||
        !code.trim()) &&
      i !== first &&
      i !== end
    )
      continue;
    rendered.push({ number: i, code });
  }
  const link = githubLink(
    { ...course, repo: step?.sourceRepo || question.sourceRepo || course.repo },
    path,
    raw === "" ? 0 : first,
    raw === "" ? 0 : end,
    revision,
  );
  const label =
    step?.sourceLabel ||
    question.sourceLabel ||
    (question.status === "course"
      ? "查看课程源码"
      : question.status === "todo"
        ? "查看原文件"
        : "查看实现");
  return (
    <section className="source-card" aria-label="对应源码">
      <div className="source-top">
        <span className="filename">
          <Code size={17} />
          {path.split("/").at(-1)}
        </span>
        <a href={link} className="source-link" target="_blank" rel="noreferrer">
          {label}
          <ArrowSquareOut size={15} />
        </a>
      </div>
      {length > 0 && (
        <div className="source-scroll" tabIndex={0} aria-label="带行号的源码">
          {rendered.map(({ number, code, skipped }) =>
            skipped ? (
              <button key={number} className="source-fold" onClick={() => setExpandedRange(rangeKey)}>
                展开中间 {skipped} 行
              </button>
            ) : (
              <div
                className={"code-line " + (number >= first && number <= end ? "highlight" : "")}
                key={number}
              >
                <span className="line-no">{number}</span>
                <code>
                  <Syntax text={code} />
                </code>
              </div>
            ),
          )}
        </div>
      )}
      {source && raw === "" && <p className="source-message">此提交中的文件为空。</p>}
      {source && raw === undefined && <p className="source-message">可在 GitHub 查看该题的原文件。</p>}
      {!source && raw === undefined && !failed && <p className="source-message">正在载入源码…</p>}
      {failed && raw === undefined && (
        <p className="source-message">
          源码片段暂时无法载入。{" "}
          <button className="text-link" onClick={() => setRetry((r) => r + 1)}>
            重试
          </button>
        </p>
      )}
    </section>
  );
}
