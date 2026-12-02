import { createFauxCore, fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai';
import { z } from 'zod';
import { ScriptedModelClient } from '../src/connectors/ai/model.js';
import { chatWrites } from '../src/modules/ai/chat-tools.js';
import type { PiProvider } from '../src/modules/personal-agent/pi-provider.js';

type FixtureOutput = {
  reply?: string;
  toolCalls?: { name: string; args: Record<string, unknown> }[];
  retentionConclusion?: string;
};
type FixtureInput = { system: string; user: string; message: string };

/** A scripted model for front-door integration tests. It exercises actual Pi dispatch and checks. */
export class ScriptedPiModel extends ScriptedModelClient {
  #chat?: (input: FixtureInput) => FixtureOutput | Promise<FixtureOutput>;

  chat(handler: (input: FixtureInput) => FixtureOutput | Promise<FixtureOutput>) {
    this.#chat = handler;
    return this;
  }

  get piProvider(): PiProvider | undefined {
    if (!this.#chat) return;
    const create = () => createFauxCore({ provider: 'fixture', models: [{ id: 'deepseek-flash' }], tokensPerSecond: 1e9 });
    return { model: create().getModel(), engine: 'scripted', streamFn: (model, context, opts) => {
      const fixture = create();
      fixture.setResponses([async () => {
        const prompt = context.messages.find(m => m.role === 'user')?.content;
        const text = typeof prompt === 'string' ? prompt : prompt?.map(p => p.type === 'text' ? p.text : '').join('') ?? '{}';
        const system = context.messages.filter(m => m.role === 'system').map(m => m.content).join('\n');
        const tools = context.messages.flatMap(m => m.role === 'toolResult'
          ? ['[工具 ' + m.toolName + ' 返回] ' + m.content.map(p => p.type === 'text' ? p.text : '').join('')]
          : []);
        const user = [text, ...tools].join('\n');
        const message = (JSON.parse(text) as { message?: string }).message ?? '';
        this.calls.push({ task: 'assistant_turn', system, user });
        const result = await this.#chat!({ system, user, message });
        const calls = (result.toolCalls ?? []).map(({ name, args }) => fauxToolCall(name,
          z.record(z.string(), z.json()).parse(chatWrites.has(name) ? { clause: message, ...args } : args)));
        if (result.retentionConclusion) calls.push(fauxToolCall('retain_conclusion', { summary: result.retentionConclusion }));
        return fauxAssistantMessage(calls.length ? [ ...(result.reply ? [{ type: 'text' as const, text: result.reply }] : []), ...calls ] : result.reply ?? '已核对。');
      }]);
      return fixture.streamSimple(model, context, opts);
    } };
  }
}
