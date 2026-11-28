import React, { useEffect, useRef, useState } from "react";
import {
  BookOpen,
  CaretDown,
  Check,
  FileCode,
  FolderOpen,
  FolderSimple,
  GithubLogo,
  List,
  X,
} from "@phosphor-icons/react";
import { coursePath, groups, locationFor } from "./catalog.js";

export function CourseBrand({ course }) {
  return (
    <span className="course-brand">
      {course.code}
      <span className="slash"> / </span>
      <span className="accent">{course.language}</span>
    </span>
  );
}

export function MobileBar({ course, openMenu }) {
  return (
    <header className="mobile-bar">
      <CourseBrand course={course} />
      <button className="menu-button" onClick={openMenu}>
        <List size={21} />
        作业目录
      </button>
    </header>
  );
}

function AssignmentGroups({ course, courseKey, selected, questions, onChoose, sheet }) {
  const initial = sheet ? groups.find((group) => group.accepts(selected)).key : null;
  const [opened, setOpened] = useState(() =>
    Object.fromEntries(groups.map((g) => [g.key, !sheet || g.key === initial])),
  );
  const [expanded, expand] = useState(null);
  const ref = useRef(null);
  const previousSelection = useRef(selected);
  useEffect(() => {
    if (previousSelection.current === selected) return;
    previousSelection.current = selected;
    const active = ref.current?.querySelector('[aria-current="page"]');
    const container = ref.current;
    if (!sheet && active && container) {
      const item = active.getBoundingClientRect(),
        bounds = container.getBoundingClientRect();
      if (item.bottom > bounds.bottom) container.scrollTop += item.bottom - bounds.bottom + 8;
      if (item.top < bounds.top) container.scrollTop -= bounds.top - item.top + 8;
    }
  }, [selected, sheet]);
  return (
    <nav className="directory-groups" ref={ref} aria-label={sheet ? "手机作业目录" : "课程作业目录"}>
      {groups.map((group) => {
        const items = course.items.filter(([id]) => group.accepts(id));
        return (
          <section className="nav-group" key={group.key}>
            <button
              className="group-toggle"
              aria-expanded={opened[group.key]}
              onClick={() => setOpened((current) => ({ ...current, [group.key]: !current[group.key] }))}
            >
              {opened[group.key] ? (
                <FolderOpen size={18} weight="fill" />
              ) : (
                <FolderSimple size={18} weight="fill" />
              )}
              <span>{group.label}</span>
              <span className="group-count">{items.length}</span>
              <CaretDown className={opened[group.key] ? "" : "closed"} size={14} />
            </button>
            {opened[group.key] && (
              <ul>
                {items.map(([id, name, topic]) => (
                  <li key={id}>
                    <div className={"nav-item " + (selected === id ? "selected" : "")}>
                      <a
                        href={locationFor(courseKey, id)}
                        aria-current={selected === id ? "page" : undefined}
                        onClick={(event) => {
                          if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
                            event.preventDefault();
                            onChoose(id);
                          }
                        }}
                      >
                        <FileCode size={15} />
                        <span>{name}</span>
                        <small>{topic}</small>
                      </a>
                      {sheet && (
                        <button
                          aria-label={name + " 题目"}
                          aria-expanded={expanded === id}
                          className="show-subquestions"
                          onClick={() => expand(expanded === id ? null : id)}
                        >
                          <CaretDown size={16} />
                        </button>
                      )}
                    </div>
                    {sheet && expanded === id && (
                      <ul className="mobile-subquestions">
                        {(questions[id] || []).map((q) => (
                          <li key={q.id}>
                            <button onClick={() => onChoose(id, q.id)}>{q.title}</button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        );
      })}
    </nav>
  );
}

function CourseLinks({ courseKey }) {
  return (
    <div className="course-links" aria-label="切换课程">
      {["cs61a", "cs61b"].map((k) => (
        <a
          href={coursePath(k)}
          key={k}
          className={k === courseKey ? "current" : ""}
          aria-current={k === courseKey ? "page" : undefined}
        >
          {k.toUpperCase()}
          {k === courseKey && <Check weight="bold" size={13} />}
        </a>
      ))}
    </div>
  );
}

export function Directory(props) {
  const { course, courseKey } = props;
  return (
    <aside className="desktop-side">
      <div className="sidebar-head">
        <a className="back-site" href="https://stonehousedesk.cn/projects">
          <BookOpen size={16} /> Stone House 作品集
        </a>
        <div>
          <CourseBrand course={course} />
        </div>
        <p>{course.subject}</p>
        <div className="directory-title">
          作业目录 <span>{course.items.length} 份作业</span>
        </div>
        <p className="directory-breakdown">
          {groups
            .map((g) => g.label + " " + course.items.filter(([id]) => g.accepts(id)).length)
            .join(" · ")}
        </p>
      </div>
      <AssignmentGroups {...props} />
      <div className="sidebar-foot">
        <CourseLinks courseKey={courseKey} />
        <a
          className="repo-icon"
          aria-label="打开课程 GitHub 仓库"
          href={"https://github.com/" + course.repo}
          rel="noreferrer"
          target="_blank"
        >
          <GithubLogo size={21} />
        </a>
      </div>
    </aside>
  );
}

export function MobileSheet({ isOpen, close, ...props }) {
  const ref = useRef(null);
  useEffect(() => {
    const el = ref.current;
    if (isOpen && !el.open) el.showModal();
    if (!isOpen && el.open) el.close();
    if (!isOpen) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const narrow = window.matchMedia("(max-width: 720px)");
    const closeOnWide = () => {
      if (!narrow.matches && el.open) el.close();
    };
    narrow.addEventListener("change", closeOnWide);
    closeOnWide();
    return () => {
      narrow.removeEventListener("change", closeOnWide);
      document.body.style.overflow = previous;
    };
  }, [isOpen]);
  return (
    <dialog
      ref={ref}
      className="directory-sheet"
      onCancel={close}
      onClose={close}
      aria-labelledby="sheet-title"
      onClick={(event) => {
        if (event.target === ref.current) {
          const r = ref.current.getBoundingClientRect();
          if (event.clientY < r.top || event.clientX < r.left || event.clientX > r.right) close();
        }
      }}
    >
      {isOpen && (
        <>
          <div className="sheet-handle" />
          <div className="sheet-head">
            <div>
              <h2 id="sheet-title">作业目录</h2>
              <p>
                {props.course.code} · {props.course.items.length} 份作业
              </p>
            </div>
            <button type="button" className="icon-button" aria-label="关闭目录" onClick={close}>
              <X size={23} />
            </button>
          </div>
          <AssignmentGroups {...props} sheet />
          <div className="sheet-footer">
            <CourseLinks courseKey={props.courseKey} />
            <a className="text-link" href="https://stonehousedesk.cn/projects">
              返回作品集
            </a>
          </div>
        </>
      )}
    </dialog>
  );
}
