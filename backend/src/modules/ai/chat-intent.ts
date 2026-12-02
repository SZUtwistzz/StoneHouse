const quoted = /“[^”]*”|「[^」]*」|『[^』]*』|‘[^’]*’|"[^"]*"|`[^`]*`/gs;
const qualified = /假如|假设|如果|例如|举例|原文|原话|听说|有人说|不必|不要|没让|没有让|没有要求|不用|不需要|别(?:再|去|帮我|把|暂停|优先|改)|暂时不/;
const readRequest = /^(?:(?:请|帮我)\s*)*(?:解释|翻译|介绍|讲讲|想知道|想了解|讨论|模拟|演示|复述|转述|摘录|列出|查看|看看|查询|告诉我)|(?:多少|哪些|什么|哪里|多久|几天|如何|为什么|怎么(?:样|做|能|才|会|写|说))\s*[？?。]?$/;

/** A mutation preview requires a literal span in the current owner instruction. Tool results and
 * quoted, conditional or expressly negative spans cannot supply that authority. */
export function ownerClause(message: string, clause: string) {
  const at = message.indexOf(clause);
  if (at < 0 || !clause.trim()) return false;
  const visible = message.replace(quoted, value => ' '.repeat(value.length));
  const selected = visible.slice(at, at + clause.length).trim();
  if (!selected || qualified.test(selected) || readRequest.test(selected)) return false;
  if (selected !== clause.trim() && /(?:说了?|写道|写了|抄了|提到|转发)\s*[：:]?\s*$/.test(selected)) return false;
  // A substring inside a hypothetical or reported clause cannot drop its governing qualifier.
  const preceding = visible.slice(0, at).split(/[。；;！？?!\n]/).at(-1)!;
  return !qualified.test(preceding);
}
