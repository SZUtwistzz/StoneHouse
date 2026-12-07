import { ZodError } from 'zod';
import { AppError } from '../../platform/errors.js';
import type { AppContext } from '../../context.js';
import { ModelUnavailableError, type ModelErrorCode } from '../../connectors/ai/model.js';
import { assignmentTools, chatReadArgs, chatWrites } from '../ai/chat-tools.js';

const allowedTools = new Set([
  'read_workspace',
  'read_record',
  'read_previous_result',
  'search_public_web',
  'read_public_page',
  'list_authorized_files',
  'check_source_activity',
  'list_materials',
  'request_material',
  'inspect_material',
  'run_script',
  'rerun_script',
  'list_skills',
  'run_skill',
  'promote_to_skill',
  'finish_work',
  'finish_review',
  'search_assistant_history',
  'retain_conclusion',
  'update_plan',
  ...Object.keys(assignmentTools),
  ...Object.keys(chatReadArgs),
  ...chatWrites.keys(),
]);
const deterministic = new Set<ModelErrorCode>([
  'MONTHLY_BUDGET_EXCEEDED',
  'NOT_CONFIGURED',
  'UNPRICED_MODEL',
  'AUTH',
  'REFUSED',
  'INVALID_OUTPUT',
  'CANDIDATE_BUDGET_EXCEEDED',
  'REVIEW_STAGE_CLOSED',
]);
const transient = new Set<ModelErrorCode>(['UPSTREAM', 'TIMEOUT', 'RATE_LIMITED']);

export function runFailure(err: unknown) {
  if (err instanceof ModelUnavailableError && (deterministic.has(err.code) || transient.has(err.code)))
    return { code: err.code, retryable: transient.has(err.code) };
  if (err instanceof ZodError) return { code: 'INVALID_OUTPUT', retryable: false };
  if (err instanceof AppError && err.status < 500 && !err.retryable)
    return { code: 'INVALID_REQUEST', retryable: false };
  return { code: 'EXECUTION_FAILED', retryable: true };
}

type Counters = { input: number | null; output: number | null; cacheRead: number | null; cacheWrite: number | null };
export type RunTrigger =
  'events' | 'review' | 'waiting' | 'watch_event' | 'watch_timeout' | 'lease_recovery' | 'revision' | 'period' | 'delegated' | 'discovery' | 'retry' | 'chat';
/** Only its methods cross the driver boundary. JSON serialization exposes no application context. */
export class RunAudit {
  readonly #ctx: AppContext;
  readonly #id: string;
  readonly #wall: () => number;
  constructor(
    ctx: AppContext,
    id: string,
    wall: () => number,
    owner: string,
    task: string | null,
    trigger: RunTrigger,
  ) {
    this.#ctx = ctx;
    this.#id = id;
    this.#wall = wall;
    const start = wall();
    ctx.db.tx(() => {
      if (trigger !== 'chat') ctx.db.run(
        `UPDATE personal_agent_runs SET status='interrupted',error_code='LEASE_ENDED',finished_at=?,
        latency_ms=MAX(0,?-started_at) WHERE owner_id=? AND task_id IS ? AND status='running' AND mode IN ('review','execute')
        AND NOT EXISTS(SELECT 1 FROM personal_agent_tasks t WHERE t.lease_id=personal_agent_runs.id)
        AND NOT EXISTS(SELECT 1 FROM personal_agent_owners o WHERE o.lease_id=personal_agent_runs.id)`,
        [start, start, owner, task],
      );
      ctx.db.run(
        'INSERT INTO personal_agent_runs(id,owner_id,task_id,mode,trigger_reason,status,created_at,started_at) VALUES(?,?,?,?,?,?,?,?)',
        [id, owner, task, trigger === 'chat' ? 'chat' : task ? 'execute' : 'review', trigger, 'running', ctx.clock.now(), start],
      );
    });
  }
  decision(kind: 'review' | 'deliver' | 'wait' | 'action' | 'skip') {
    this.#ctx.db.run("UPDATE personal_agent_runs SET decision_kind=? WHERE id=? AND status='running'", [
      kind,
      this.#id,
    ]);
  }
  tool(name: string) {
    if (!allowedTools.has(name)) return;
    this.#ctx.db.run(
      "UPDATE personal_agent_runs SET tool_names=json_insert(tool_names,'$[#]',?) WHERE id=? AND status='running'",
      [name, this.#id],
    );
  }
  sensitiveSource() {
    this.#ctx.db.run("UPDATE personal_agent_runs SET tainted_private=1 WHERE id=? AND status='running'", [this.#id]);
  }
  round(bytes: number) {
    this.#rounds++;
    this.#ctx.db.run(
      `UPDATE personal_agent_runs SET rounds=rounds+1,
      input_tokens=NULL,output_tokens=NULL,cache_read_tokens=NULL,cache_write_tokens=NULL,input_bytes=MAX(COALESCE(input_bytes,0),?)
      WHERE id=? AND status='running'`,
      [bytes, this.#id],
    );
  }
  #completedRounds = 0;
  #rounds = 0;
  #totals: Counters = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  usage(counts: Counters) {
    this.#completedRounds++;
    for (const key of ['input', 'output', 'cacheRead', 'cacheWrite'] as const) {
      const n = counts[key],
        previous = this.#totals[key];
      this.#totals[key] = n === null || previous === null || !Number.isSafeInteger(n) || n < 0 ? null : previous + n;
    }
    const { input, output, cacheRead, cacheWrite } = this.#totals;
    this.#ctx.db.run(
      `UPDATE personal_agent_runs SET input_tokens=?,output_tokens=?,cache_read_tokens=?,cache_write_tokens=?
      WHERE id=? AND status='running'`,
      [input, output, cacheRead, cacheWrite, this.#id],
    );
  }
  get tokenCounts() {
    const known = this.#completedRounds > 0 && this.#completedRounds === this.#rounds;
    return { inputTokens: known ? this.#totals.input : null, outputTokens: known ? this.#totals.output : null };
  }
  finish(status: 'succeeded' | 'failed' | 'interrupted', code: string | null = null) {
    const end = this.#wall();
    this.#ctx.db.run(
      `UPDATE personal_agent_runs SET status=?,error_code=?,finished_at=?,latency_ms=MAX(0,?-started_at),
      input_tokens=CASE WHEN rounds=? THEN input_tokens END,output_tokens=CASE WHEN rounds=? THEN output_tokens END,
      cache_read_tokens=CASE WHEN rounds=? THEN cache_read_tokens END,cache_write_tokens=CASE WHEN rounds=? THEN cache_write_tokens END
      WHERE id=? AND status='running'`,
      [
        status,
        code,
        end,
        end,
        this.#completedRounds,
        this.#completedRounds,
        this.#completedRounds,
        this.#completedRounds,
        this.#id,
      ],
    );
  }
}
