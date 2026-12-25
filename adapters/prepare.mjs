import { prepare } from "./codex.js";

// 仅经标准输入输出交换临时上下文，禁止记录原始会话或在命令行携带消息。
try {
  let input = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) {
    input += chunk;
    if (input.length > 256000) throw new RangeError();
  }
  const value = JSON.parse(input);
  const plan = prepare(value, { policies: Array.isArray(value.policies) ? value.policies : [] });
  if (plan) process.stdout.write(JSON.stringify(plan));
  else process.exitCode = 2;
} catch {
  process.exitCode = 1;
}
