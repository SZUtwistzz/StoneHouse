import React, { useEffect, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowRight,
  CaretRight,
  CheckCircle,
  CircleDashed,
  Code,
  ListBullets,
} from "@phosphor-icons/react";
import { courses, groups, locationFor, readLocation, statusNames } from "./catalog.js";
import { Directory, MobileBar, MobileSheet } from "./Directory.jsx";
import { Related } from "./SourceView.jsx";
import Playground from "./Playground.jsx";
const firstChoices = {
  "cs61a.hw04": "balanced",
  "cs61a.lab03": "make-onion",
  "cs61a.lab04": "buy",
  "cs61a.lab05": "sprout-leaves",
  "cs61a.lab07": "free-checking",
};
const cleanTitle = (title) => title.replace(/^\s*(?:(?:Q|题)\s*)?\d+(?:\.\d+)?\s*[·、:：]\s*/iu, "");

function QuestionList({ questions, active, assignment, courseKey, name, onChoose }) {
  return (
    <section id="question-list" className="question-section" aria-labelledby="questions-title">
      <div className="section-heading">
        <div>
          <ListBullets size={20} />
          <h2 id="questions-title">{name} 题单</h2>
        </div>
        <span>{questions.length} 题</span>
      </div>
      <ul className="question-list">
        {questions.map((question, i) => (
          <li key={question.id}>
            <a
              className={question.id === active ? "active" : ""}
              href={locationFor(courseKey, assignment, question.id)}
              aria-current={question.id === active ? "true" : undefined}
              onClick={(event) => {
                if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
                  event.preventDefault();
                  onChoose(assignment, question.id);
                }
              }}
            >
              <span className="question-number">{String(i + 1).padStart(2, "0")}</span>
              <span>{cleanTitle(question.title)}</span>
              <span className={"status " + question.status}>
                {question.status === "ready" ? <CheckCircle size={15} /> : <CircleDashed size={15} />}{" "}
                {statusNames[question.status]}
              </span>
              <CaretRight size={15} />
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function App({ catalog, Featured }) {
  const [route, setRoute] = useState(() => readLocation(new URL(window.location.href)));
  const [sheet, setSheet] = useState(false);
  const mainRef = useRef(null),
    titleRef = useRef(null),
    userNavigated = useRef(false);
  const { key, assignment, requested } = route,
    course = courses[key];
  const [, name, topic] = course.items.find(([id]) => id === assignment);
  const questions = catalog[assignment];
  const desired = requested || (assignment === course.legacyOpening.assignment
    ? course.legacyOpening.question : firstChoices[key + "." + assignment]);
  const question = questions.find((q) => q.id === desired) || questions[0];
  const featuredProject = assignment === course.opener || (key === "cs61b" && assignment === "proj2b");
  const showFeatured = Boolean(Featured && featuredProject && !requested);
  const cats = key === "cs61a" && assignment === "cats" && question.id === "minimum-mewtations";
  const guitar = key === "cs61b" && assignment === "proj1c" && question.id === "guitar-string";
  const heading = showFeatured ? (key === "cs61a" ? "地下蚁巢" : assignment === "proj2b" ? "词义图" : "历年词频")
    : cats ? "递归纠错" : guitar ? "吉他弦" : cleanTitle(question.title);
  const projectName = showFeatured && key === "cs61b" ? "NGordnet" : name;
  const category = groups.find((g) => g.accepts(assignment));
  function choose(id, questionId) {
    const url = locationFor(key, id, questionId);
    if (url !== window.location.pathname + window.location.search)
      window.history.pushState(null, "", url);
    userNavigated.current = true;
    setSheet(false);
    setRoute(readLocation(new URL(window.location.href)));
  }
  useEffect(() => {
    const pop = () => {
      userNavigated.current = true;
      setSheet(false);
      setRoute(readLocation(new URL(window.location.href)));
    };
    window.addEventListener("popstate", pop);
    return () => window.removeEventListener("popstate", pop);
  }, []);
  useEffect(() => {
    document.title = projectName + " · " + heading + " | " + course.code + " · SZUtwistzz";
    document.documentElement.dataset.course = key;
    if (userNavigated.current) {
      mainRef.current?.scrollTo(0, 0);
      window.scrollTo(0, 0);
      titleRef.current?.focus({ preventScroll: true });
      userNavigated.current = false;
    }
  }, [key, projectName, heading, route, course.code]);
  const directory = {
    course,
    courseKey: key,
    selected: assignment,
    questions: catalog,
    onChoose: choose,
  };
  return (
    <div className={"workbench " + key}>
      <a className="skip-link" href="#exercise">
        跳到当前题目
      </a>
      <MobileBar course={course} openMenu={() => setSheet(true)} />
      <Directory {...directory} />
      <main className="workspace" ref={mainRef} id="exercise">
        <div className="workspace-inner">
          <div className="crumb">
            <span>
              {category.label === "Project" ? "Project" : category.label} <CaretRight size={12} /> {name}{" "}
              <CaretRight size={12} /> {topic}
            </span>
            <a href="#question-list">
              本份题单 <span>{questions.length}</span>
              <ArrowDown size={13} />
            </a>
          </div>
          <header className={"exercise-heading" + (showFeatured ? " featured-heading" : "")}>
            <h1 ref={titleRef} tabIndex={-1}>
              {projectName} <span className="middot">·</span> {heading}
            </h1>
            {!showFeatured && <p>
              {question.status !== "ready" && (
                <span className={"current-status status " + question.status}>
                  {statusNames[question.status]}
                </span>
              )}
              {cats
                ? "改一个字母，看看 Python 如何递归算出两个词之间的编辑距离。"
                : guitar
                  ? "拨动一根弦，听听 Java 双端队列里的采样值如何合成为一个音。"
                  : question.summary}
            </p>}
          </header>
          {showFeatured ? (
            <Featured key={assignment} course={course} courseKey={key} initialGraph={assignment === "proj2b"} />
          ) : (
            <>
              {featuredProject && <a className="featured-return" href={locationFor(key, assignment)}
                onClick={(e) => { if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) { e.preventDefault(); choose(assignment); } }}>
                {key === "cs61a" ? "进入完整 Ants 对局" : "打开 NGordnet 查询"} <ArrowRight size={15} />
              </a>}
              <Playground key={key + "/" + assignment + "/" + question.id}
                {...{ course, courseKey: key, question, cats, guitar }} />
              <Related courseKey={key} course={course} question={question} onChoose={choose} />
            </>
          )}
          <QuestionList
            {...{ questions, assignment, courseKey: key, name, onChoose: choose }}
            active={showFeatured ? null : question.id}
          />
          <footer className="workspace-foot">
            <span>
              <Code size={15} /> SZUtwistzz · 深圳大学
            </span>
            <span>{showFeatured ? course.language + " 课程实现" : "浏览器重演"} · 源码版本 {course.revision.slice(0, 7)}</span>
            <a href={"https://github.com/" + course.repo} target="_blank" rel="noreferrer">
              {course.code} 仓库 <ArrowRight size={14} />
            </a>
          </footer>
        </div>
      </main>
      <MobileSheet {...directory} isOpen={sheet} close={() => setSheet(false)} />
    </div>
  );
}
