// This worker receives only the selected immutable bytes. The untrusted program runs inside
// a fresh QuickJS WASM heap. No Node function, module loader, file descriptor or network
// binding is installed in that heap. The parent can terminate even a stalled WASM call.
import { parentPort, workerData } from 'node:worker_threads';
import { DefaultIntrinsics, getQuickJS } from 'quickjs-emscripten';

async function run() {
  const { script, inputs, params, outputLimit } = workerData;
  const wasm = await getQuickJS();
  const runtime = wasm.newRuntime();
  runtime.setMemoryLimit(80 * 1024 * 1024);
  runtime.setMaxStackSize(384 * 1024);
  const deadline = Date.now() + 900;
  runtime.setInterruptHandler(() => Date.now() >= deadline);
  const vm = runtime.newContext({ intrinsics: { ...DefaultIntrinsics, Date: false } });
  try {
    const payload = vm.newString(JSON.stringify({ inputs, params }));
    vm.setProp(vm.global, 'payload', payload);
    payload.dispose();
    const scope = vm.evalCode(
      `
      Object.defineProperty(Math, 'random', { value: undefined, writable: false, configurable: false });
      const { inputs, params } = JSON.parse(globalThis.payload);
      delete globalThis.payload;
    `,
      'scope.js',
      { type: 'global' },
    );
    if (scope.error) {
      scope.error.dispose();
      return { errorCode: 'SCRIPT_LIMIT' };
    }
    scope.value.dispose();
    const value = vm.evalCode('(() => { "use strict";\n' + script + '\n})()', 'task.js', { type: 'global' });
    if (value.error) {
      try {
        if (Date.now() >= deadline) return { errorCode: 'SCRIPT_LIMIT' };
        // Never copy user-controlled messages or stacks into a receipt. Only stringify
        // bounded primitive fields and translate virtual task.js locations locally.
        const field = (key: string, limit: number) =>
          vm.getProp(value.error, key).consume((v) => {
            if (vm.typeof(v) !== 'string') return '';
            const length = vm.getProp(v, 'length').consume((n) => vm.getNumber(n));
            return length <= limit ? vm.getString(v) : '';
          });
        const messages = {
          TypeError: '操作所用的数据类型不匹配。',
          ReferenceError: '脚本引用了未定义的名称。',
          SyntaxError: '脚本语法有误。',
          RangeError: '数值或索引超出范围。',
          Error: '脚本运行时发生错误。',
        };
        const name = field('name', 32);
        const type = Object.hasOwn(messages, name) ? (name as keyof typeof messages) : 'Error';
        const detail = field('message', 512);
        let message = messages[type];
        if (type === 'TypeError' && /^cannot (?:read|set) property .* of (?:null|undefined)$/.test(detail))
          message = '读取或设置属性前，请检查对象是否为空。';
        else if (type === 'TypeError' && /not a function$/.test(detail))
          message = '当前值不可作为函数调用。';
        else if (type === 'SyntaxError' && /^unexpected token/.test(detail))
          message = '表达式存在语法错误，请检查相邻的符号。';
        const frame = /^\s*at (?:[^()\n]* \()?task\.js:(\d{1,6})(?::\d{1,6})?\)?$/m.exec(field('stack', 8192));
        const line = frame ? Number(frame[1]) - 1 : 0;
        return {
          errorCode: 'SCRIPT_FAILED',
          diagnostic: {
            type,
            message,
            line: line > 0 && line <= script.split('\n').length ? line : null,
          },
        };
      } finally {
        value.error.dispose();
      }
    }
    try {
      const isText = vm.typeof(value.value) === 'string';
      if (!isText && vm.typeof(value.value) !== 'object') return { errorCode: 'SCRIPT_OUTPUT' };
      const data = isText ? value.value : vm.getProp(value.value, 'base64');
      try {
        if (vm.typeof(data) !== 'string') return { errorCode: 'SCRIPT_OUTPUT' };
        const length = vm.getProp(data, 'length').consume((handle) => vm.getNumber(handle));
        if (length > (isText ? outputLimit : 4 * Math.ceil(outputLimit / 3)))
          return { errorCode: 'SCRIPT_OUTPUT_LIMIT' };
        const contents = vm.getString(data);
        if (isText && Buffer.byteLength(contents) > outputLimit) return { errorCode: 'SCRIPT_OUTPUT_LIMIT' };
        return { encoding: isText ? 'utf8' : 'base64', contents };
      } finally {
        if (!isText) data.dispose();
      }
    } finally {
      value.value.dispose();
    }
  } finally {
    vm.dispose();
    runtime.dispose();
  }
}

try {
  parentPort!.postMessage(await run());
} catch {
  parentPort!.postMessage({ errorCode: 'SCRIPT_FAILED' });
}
