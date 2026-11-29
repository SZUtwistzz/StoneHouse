import React, { useEffect, useRef, useState } from "react";
import { CaretDown, CaretRight, Check, GitBranch, Plus } from "@phosphor-icons/react";
import { getChildren, lookupSenses } from "./ngordnet-engine.js";

const pageSize = 12;

function preferredSense(rows) {
  return rows.find((row) => row.words.includes("computer_hardware")) || rows[0];
}

function nodeLabel(node, word) {
  if (word === "hardware" && node.words.includes("computer_hardware")) return "computer_hardware";
  if (word && node.words.includes(word)) return word;
  return node.words.find((term) => /^[a-z]+$/.test(term)) || node.words[0];
}

function Term({ word }) {
  return word.split(/(?<=[_-])/u).map((part, i) => (
    <React.Fragment key={i}>{i > 0 && <wbr />}{part}</React.Fragment>
  ));
}

function AddWord({ term, chartWords, add, pending }) {
  const included = chartWords.includes(term);
  const label = included ? term + " 已在词频图中" : "将 " + term + " 加入词频图";
  return (
    <button type="button" className="ng-add-term" onClick={() => add(term)} aria-label={label}
      title={label} disabled={included || pending} data-term={term}>
      {included ? <Check size={15} /> : <Plus size={16} weight="bold" />}
    </button>
  );
}

function Branch({ node, parent, first, last, ancestors, model }) {
  const { rootWord, selected, expanded, children, failures, limits, activate, retry, showMore, addProps } = model;
  const label = nodeLabel(node, parent ? null : rootWord);
  const isOpen = node.hasChildren && expanded.has(node.id) && !ancestors.includes(node.id);
  const rows = children[node.id], limit = limits[node.id] || pageSize;
  const visible = rows?.slice(0, limit);
  return (
    <li className={"ng-branch" + (parent ? " ng-child" : "")}>
      {parent && (
        <svg className="ng-edge" viewBox="0 0 26 100" preserveAspectRatio="none" aria-hidden="true"
          data-from={parent.id} data-to={node.id}>
          <path d={"M1 " + (first ? 50 : 0) + "V" + (last ? 50 : 100) + "M1 50H26"} />
        </svg>
      )}
      <div className={"ng-node" + (selected.id === node.id ? " ng-node-current" : "")}>
        <button type="button" className="ng-choose-node"
          aria-expanded={node.hasChildren ? Boolean(isOpen) : undefined}
          aria-label={(node.hasChildren ? isOpen ? "收起 " : "展开 " : "查看 ") + label + " 的词义"}
          onClick={() => activate(node, parent)}>
          <span><small>#{node.id}</small><b><Term word={label} /></b></span>
          {node.hasChildren && (isOpen ? <CaretDown size={13} /> : <CaretRight size={13} />)}
        </button>
        <AddWord term={label} {...addProps} />
      </div>
      {isOpen && (
        <ul className="ng-branches" aria-label={label + " 的直接下位词义"}>
          {failures[node.id]
            ? <li className="ng-branch-message" role="alert">下位词义载入失败。 <button onClick={() => retry(node.id)}>重试</button></li>
            : !rows
              ? <li className="ng-branch-message" role="status">正在读取下一层…</li>
              : visible.map((child, i) => (
                <Branch key={child.id} node={child} parent={node} first={i === 0} last={i === visible.length - 1}
                  ancestors={[...ancestors, node.id]} model={model} />
              ))}
          {rows?.length > limit && (
            <li className="ng-branch-message">
              <button type="button" onClick={() => showMore(node.id, limit + pageSize)}>
                再看 {Math.min(pageSize, rows.length - limit)} 个下位词义
              </button>
            </li>
          )}
        </ul>
      )}
    </li>
  );
}

function SynsetTree({ word, root, senses, visible, chartWords, add, pending, onContext }) {
  const [selection, setSelection] = useState({ node: root, parent: null });
  const [expanded, setExpanded] = useState(() => new Set(root.hasChildren ? [root.id] : []));
  const [children, setChildren] = useState({});
  const [failures, setFailures] = useState({});
  const [limits, setLimits] = useState({});
  const live = useRef(false), inFlight = useRef(new Set());
  function readLayer(id) {
    if (inFlight.current.has(id)) return;
    inFlight.current.add(id);
    setFailures((old) => ({ ...old, [id]: false }));
    getChildren(id)
      .then((rows) => { if (live.current) setChildren((old) => ({ ...old, [id]: rows })); })
      .catch(() => { if (live.current) setFailures((old) => ({ ...old, [id]: true })); })
      .finally(() => inFlight.current.delete(id));
  }
  useEffect(() => {
    live.current = true;
    readLayer(root.id);
    return () => { live.current = false; };
  }, [root.id]);
  const neighbors = children[selection.node.id];
  useEffect(() => {
    if (visible) onContext({ word, senses, ...selection, children: neighbors });
  }, [visible, word, senses, selection, neighbors, onContext]);
  function activate(node, parent) {
    setSelection({ node, parent });
    if (!children[node.id]) readLayer(node.id);
    if (!node.hasChildren) return;
    setExpanded((old) => {
      const next = new Set(old);
      if (next.has(node.id)) next.delete(node.id);
      else next.add(node.id);
      return next;
    });
  }
  const addProps = { chartWords, add, pending };
  const model = {
    rootWord: word, selected: selection.node, expanded, children, failures, limits, activate,
    retry: readLayer, showMore: (id, limit) => setLimits((old) => ({ ...old, [id]: limit })), addProps,
  };
  return (
    <>
      <div className="ng-graph-scroll" role="region" aria-label="有向词义图" tabIndex={0}>
        <ul className="ng-tree"><Branch node={root} first last ancestors={[]} model={model} /></ul>
      </div>
      <div className="ng-sense-detail">
        <span><GitBranch size={17} /> #{selection.node.id}</span>
        <div>
          <p lang="en">{selection.node.gloss}</p>
          <ul aria-label="本词义的同义词">
            {selection.node.words.map((term) => (
              <li key={term}><span>{term}</span><AddWord term={term} {...addProps} /></li>
            ))}
          </ul>
        </div>
      </div>
    </>
  );
}

export default function WordNetGraph({ initialWord, visible, chartWords, pending, add, onContext }) {
  const [input, setInput] = useState(initialWord);
  const [lookup, setLookup] = useState({ word: initialWord });
  const [found, setFound] = useState(null);
  const [rootId, setRootId] = useState(null);
  const [failed, setFailed] = useState(false);
  const [validation, setValidation] = useState(false);
  const search = useRef(null), composing = useRef(false);
  useEffect(() => {
    let active = true;
    setFailed(false);
    setFound(null);
    lookupSenses(lookup.word)
      .then((senses) => {
        if (!active) return;
        setRootId(preferredSense(senses)?.id ?? null);
        setFound({ word: lookup.word, senses });
      })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [lookup]);
  useEffect(() => {
    if (visible && found && !found.senses.length)
      onContext({ word: found.word, senses: found.senses, node: null });
  }, [visible, found, onContext]);
  const root = found?.senses.find((sense) => sense.id === rootId);
  function submit(event) {
    event.preventDefault();
    if (composing.current) return;
    const word = input.trim();
    setValidation(!word);
    if (!word) { search.current?.focus(); return; }
    setLookup({ word });
  }
  return (
    <div className="ng-explorer">
      <form className="ng-graph-controls" noValidate onSubmit={submit}>
        <label htmlFor="ng-graph-word">起点词</label>
        <div className="ng-graph-search">
          <input id="ng-graph-word" type="text" list="ng-query-words" value={input} ref={search}
            onChange={(event) => { setInput(event.target.value); setValidation(false); }}
            onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }}
            onKeyDown={(event) => { if (event.key === "Enter" && event.nativeEvent.isComposing) event.preventDefault(); }}
            aria-invalid={validation || undefined} aria-describedby={validation ? "ng-graph-error" : undefined}
            autoCapitalize="none" autoComplete="off" spellCheck={false} />
          <datalist id="ng-query-words">{chartWords.map((word) => <option key={word} value={word} />)}</datalist>
          <button type="submit">查词义</button>
        </div>
        {found?.senses.length > 1 && (
          <>
            <label htmlFor="ng-sense">词义</label>
            <select id="ng-sense" value={rootId} onChange={(event) => setRootId(Number(event.target.value))}>
              {found.senses.map((sense) => (
                <option key={sense.id} value={sense.id}>
                  {sense.words.find((term) => term !== found.word) || sense.words[0]} · #{sense.id}
                </option>
              ))}
            </select>
          </>
        )}
      </form>
      {validation && <p className="ng-graph-note" role="alert" id="ng-graph-error">请输入要查词义的单词。</p>}
      {failed ? <p className="ng-graph-note" role="alert">词义数据载入失败。 <button onClick={() => setLookup({ ...lookup })}>重试</button></p>
        : !found ? <p className="ng-graph-note" role="status">正在读取 WordNet 词义…</p>
        : !root ? <p className="ng-graph-note" role="status">WordNet 没有收录「{found.word}」。可换一个起点词。</p>
        : <SynsetTree key={found.word + "/" + rootId} word={found.word} root={root} senses={found.senses}
            visible={visible} chartWords={chartWords} pending={pending} add={add} onContext={onContext} />}
    </div>
  );
}
