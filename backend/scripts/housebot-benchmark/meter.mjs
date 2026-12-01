import { AsyncLocalStorage } from 'node:async_hooks';
import { DatabaseSync } from 'node:sqlite';
import { protocol } from './protocol.mjs';

const turns = new AsyncLocalStorage();
const knownTools = new Set(['read_workspace','read_record','search_public_web','read_public_page','check_source_activity',
  'list_authorized_files','list_materials','request_material','inspect_material','run_script','rerun_script',
  'finish_review','finish_work','search_workspace','read_workspace_record']);
const nameOf = name => knownTools.has(name) ? name : 'other';
const has = (obj, key) => obj !== null && typeof obj === 'object' && Object.hasOwn(obj, key);
const clock = () => Math.round(performance.now());
export function scriptFields(args, allowedName) {
  const name = typeof args?.name === 'string' ? args.name : null;
  const suffix = name?.match(/\.[a-z0-9]+$/i)?.[0];
  return {suffixAllowed: name === null ? null : !!(suffix && allowedName?.('result'+suffix)), name: has(args, 'name'), filename: has(args, 'filename'), fileName: has(args, 'fileName'),
    script: has(args, 'script'), params: has(args, 'params'), inputIds: has(args, 'inputIds'),
    paramsFilename: has(args?.params, 'filename'), paramsFileName: has(args?.params, 'fileName')};
}

// Pi 1.7 emits tool_execution_start with the model's argument object before prepareToolCall
// validates it. Installing this listener only in the isolated replay process works on both SHAs.
export function instrumentPi(Agent, allowedName) {
  const prompt = Agent.prototype.prompt;
  Agent.prototype.prompt = async function (...args) {
    const turn = turns.getStore();
    if (!turn) return prompt.apply(this, args);
    const unsubscribe = this.subscribe(event => {
      if (event.type === 'message_end' && event.message.role === 'assistant') {
        turn.verifyModel(event.message.model);
        turn.endCall(event.message.stopReason === 'error' || event.message.stopReason === 'aborted');
      } else if (event.type === 'tool_execution_start') {
        const name = nameOf(event.toolName);
        turn.trace('tool_start', {turn: turn.id, call: turn.call, tool: name,
          ...(name === 'run_script' ? {fields: scriptFields(event.args, allowedName)} : {})});
        turn.stage = 'after_' + name;
      } else if (event.type === 'tool_execution_end') {
        const error = !!(event.isError || event.result?.isError);
        turn.trace('tool_end', {turn: turn.id, call: turn.call, tool: nameOf(event.toolName), error});
        if (error) turn.stage = 'tool_repair';
      }
    });
    try { return await prompt.apply(this, args); } finally { unsubscribe(); }
  };
  return () => { Agent.prototype.prompt = prompt; };
}

export function createLedger(path) {
  const db = new DatabaseSync(path);
  try {
    db.exec(`CREATE TABLE bench_arm_calls(
      seq INTEGER PRIMARY KEY, charge_id TEXT NOT NULL UNIQUE, case_id TEXT NOT NULL, turn INTEGER NOT NULL,
      purpose TEXT NOT NULL, stage TEXT NOT NULL, logical_at INTEGER NOT NULL, started_ms INTEGER NOT NULL,
      duration_ms INTEGER, provider_error INTEGER NOT NULL DEFAULT 0, model TEXT NOT NULL,
      reserved INTEGER NOT NULL, charged INTEGER, input_tokens INTEGER, output_tokens INTEGER,
      exposure INTEGER NOT NULL)`);
  } finally { db.close(); }
}

export function readMeter(path, caseId) {
  const db = new DatabaseSync(path, {readOnly: true});
  try {
    const predicate = caseId ? ' WHERE case_id=?' : '';
    const args = caseId ? [caseId] : [];
    return {...db.prepare(`SELECT count(*) calls,
      count(CASE WHEN input_tokens+output_tokens>0 AND charged IS NOT NULL THEN 1 END) authenticated,
      coalesce(sum(charged),0) chargedMicrocents,
      coalesce(sum(CASE WHEN charged IS NULL THEN reserved ELSE 0 END),0) outstandingMicrocents,
      coalesce(sum(exposure),0) accountedMicrocents FROM bench_arm_calls` + predicate).get(...args)};
  } finally { db.close(); }
}
export function safeModel(id) {
  return /^(?:deepseek-flash(?:-[\d.-]+)?|deepseek-v4\.1-flash(?:-[\d.-]+)?)$/i.test(id ?? '') ? id : 'unrecognized';
}
export function readCalls(path, caseId) {
  const db = new DatabaseSync(path, {readOnly: true});
  try {
    return db.prepare(`SELECT seq,turn,purpose,stage,logical_at AS logicalAt,started_ms AS startedWallMs,
      duration_ms AS durationMs,provider_error AS providerError,model,reserved AS reservedMicrocents,
      charged AS chargedMicrocents,exposure AS accountedMicrocents,input_tokens AS inputTokens,
      output_tokens AS outputTokens FROM bench_arm_calls WHERE case_id=? ORDER BY seq`).all(caseId)
      .map(row => ({...row, model: safeModel(row.model)}));
  } finally { db.close(); }
}

export function providerFailure(code, admittedTransportError) {
  if (['NOT_CONFIGURED','AUTH','UNPRICED_MODEL'].includes(code)) return true;
  if (code === 'INVALID_OUTPUT' || code === 'MONTHLY_BUDGET_EXCEEDED') return false;
  return admittedTransportError;
}

export function attachMeter(db, {path, caseId, armCents, trace, now}) {
  if (!Number.isSafeInteger(armCents) || armCents <= 0 || !Number.isSafeInteger(armCents * 1e6)) throw Error('INVALID_CAP');
  const cap = armCents * 1e6;
  const inputRate = Math.round(protocol.usdToRmb * 100 * protocol.peakInputUsdPerMillion);
  const outputRate = Math.round(protocol.usdToRmb * 100 * protocol.peakOutputUsdPerMillion);
  db.run('ATTACH DATABASE ? AS bench_budget', [path]);
  // Keep the same budget visible inside the product's owner-level meter in each fresh world.
  const prior = db.get('SELECT coalesce(sum(exposure),0) used FROM bench_arm_calls').used;
  if (prior) db.run(`INSERT INTO ai_model_charges(id,owner_id,task,model,input_tokens,output_tokens,
    reserved_microcents,charged_microcents,created_at) VALUES('bench_carry','own_bench','bench.carry',?,0,0,?,?,?)`,
    [protocol.model, prior, prior, now()]);
  db.raw.function('bench_case', () => caseId);
  db.raw.function('bench_turn', () => turns.getStore()?.id ?? 0);
  db.raw.function('bench_stage', () => turns.getStore()?.stage ?? 'opening');
  db.raw.function('bench_wall', clock);
  db.raw.function('bench_model', safeModel);
  db.raw.function('bench_started', seq => {
    const turn = turns.getStore();
    if (turn) { turn.call = seq; turn.started = clock(); }
    return 0;
  });
  // Both databases use rollback journals. The product reservation and durable, run-wide
  // reservation commit together before any provider call. Outstanding holds survive crashes.
  db.exec(`CREATE TEMP TRIGGER bench_cap BEFORE INSERT ON main.ai_model_charges BEGIN
    SELECT CASE WHEN NEW.model != 'deepseek-flash' THEN RAISE(ABORT,'BENCH_MODEL_CHANGED') END;
    SELECT CASE WHEN NEW.reserved_microcents<=0 OR NEW.reserved_microcents+
      (SELECT coalesce(sum(exposure),0) FROM bench_arm_calls)>${cap} THEN RAISE(ABORT,'BENCH_CAP_DENIED') END;
  END;
  CREATE TEMP TRIGGER bench_reserve AFTER INSERT ON main.ai_model_charges BEGIN
    INSERT INTO bench_arm_calls(charge_id,case_id,turn,purpose,stage,logical_at,started_ms,model,reserved,exposure)
      VALUES(NEW.id,bench_case(),bench_turn(),CASE WHEN NEW.task LIKE '%.review' THEN 'review' ELSE 'work' END,
        bench_stage(),NEW.created_at,bench_wall(),NEW.model,NEW.reserved_microcents,NEW.reserved_microcents);
    SELECT bench_started(last_insert_rowid());
  END;
  CREATE TEMP TRIGGER bench_settle AFTER UPDATE OF charged_microcents ON main.ai_model_charges
    WHEN OLD.charged_microcents IS NULL AND NEW.charged_microcents IS NOT NULL BEGIN
    UPDATE bench_arm_calls SET input_tokens=NEW.input_tokens,output_tokens=NEW.output_tokens,
      charged=NEW.charged_microcents,model=bench_model(NEW.model),
      exposure=max(NEW.charged_microcents,NEW.input_tokens*${inputRate}+NEW.output_tokens*${outputRate})
      WHERE charge_id=NEW.id;
  END;`);

  let id = 0, denied = 0, unavailable = false, failedTurns = 0;
  const refused = [];
  function wrap(native, purpose) {
    return (owner, input, signal) => {
      // SQLite serializes admissions. Native review and task leases can run concurrently.
      const job = (async () => {
        if (unavailable) throw Error('PROVIDER_UNAVAILABLE');
        const turn = {id: ++id, stage: 'opening', call: null, started: null, trace,
          verifyModel(id) {
            if (id && id.toLowerCase() !== protocol.model && id.toLowerCase() !== protocol.providerSnapshot.toLowerCase()) {
              unavailable = true;
              trace('provider_model_changed', {turn:this.id});
            }
          },
          endCall(error) {
            if (this.call !== null && this.started !== null) {
              db.run('UPDATE bench_arm_calls SET duration_ms=?,provider_error=? WHERE seq=?',
                [clock() - this.started, error, this.call]);
              this.started = null;
            }
          }};
        const started = clock();
        trace('turn_start', {turn:turn.id,purpose});
        return turns.run(turn, async () => {
          let transportError = false;
          const end = turn.endCall.bind(turn);
          turn.endCall = error => { transportError ||= Boolean(error && turn.started !== null); end(error); };
          try {
            const result = await native(owner, input, signal);
            failedTurns = 0;
            return result;
          } catch (err) {
            if (err?.code === 'MONTHLY_BUDGET_EXCEEDED' || err?.message === 'BENCH_CAP_DENIED') {
              denied++;
              refused.push({purpose, task: input.task?.id});
              trace('reservation_denied', {turn: turn.id, purpose, stage: turn.stage, afterCall: turn.call});
            } else if (providerFailure(err?.code, transportError)) {
              // An actual provider error with no usable subsequent decision is unscored.
              failedTurns++;
              unavailable = ['AUTH','NOT_CONFIGURED','UNPRICED_MODEL'].includes(err?.code) || failedTurns >= 3;
              trace(unavailable ? 'provider_unavailable' : 'provider_retry', {turn: turn.id, purpose, consecutive:failedTurns});
            } else {
              failedTurns = 0;
              trace('turn_error', {turn: turn.id, purpose,
                code: ['INVALID_OUTPUT','TIMEOUT'].includes(err?.code) ? err.code : 'turn_failed'});
            }
            throw err;
          } finally { end(false); trace('turn_end',{turn:turn.id,purpose,wallMs:clock()-started}); }
        });
      })();
      return job;
    };
  }
  return {
    wrap, get denied() { return denied; }, get unavailable() { return unavailable; },
    affordable: () => !unavailable && db.get('SELECT coalesce(sum(exposure),0) n FROM bench_arm_calls').n < cap,
    afterTick(nextEvent) {
      const retry = Math.min(nextEvent, now() + protocol.reservationRetryMs);
      for (const {purpose, task} of refused.splice(0)) {
        if (purpose === 'review') {
          db.run('UPDATE personal_agent_owners SET retry_at=? WHERE owner_id=? AND failures>0', [retry,'own_bench']);
        } else {
          db.run('UPDATE personal_agent_tasks SET retry_at=? WHERE task_id=? AND failures>0', [retry, task]);
        }
      }
    },
  };
}
