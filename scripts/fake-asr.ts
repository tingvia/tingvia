// 假的听写引擎（TINGVIA_TTS_LAUNCHER="bun scripts/fake-asr.ts"）：不用下载模型，念的内容从电子书里取，协议同 server/src/follow/engine.ts。
// 看录音的文件名：带「别的书」念不相干的话；带「坏掉」报错（FAKE_ASR_DIR 里有 fixed 文件就不报）；「第 N 集」念第 N 章，其余念整本。
// FAKE_ASR_DIR 里有 hold 文件时，听到一半停住等它删掉。用来测后台界面（scripts/admin-ui.sh）
import { existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { extractEpub } from "../server/src/tts/epub";
import { BYTES } from "../server/src/follow/tables";

const flag = (name: string) => existsSync(join(process.env.FAKE_ASR_DIR!, name));
const send = (o: unknown) => process.stdout.write(JSON.stringify(o) + "\n");
const OTHER = "猪羊牛马鸡鸭鹅兔鼠虎龙蛇猴狗豹狼熊鹿";

async function lines(path: string): Promise<string[]> {
  if (path.includes("别的书")) return Array.from({ length: 40 }, (_, i) => Array.from({ length: 14 }, (_, k) => OTHER[(i * 7 + k * k * 5 + k * i) % OTHER.length]).join(""));
  const epub = [...new Bun.Glob("*.epub").scanSync(dirname(path))][0]!;
  const book = await extractEpub(epub.startsWith("/") ? epub : join(dirname(path), epub));
  const n = /第\s*(\d+)\s*集/.exec(basename(path))?.[1];
  return (n ? [book.chapters[Number(n) - 1]!] : book.chapters).flatMap((c) => c.sentences.map((s) => s.text));
}

async function listen(path: string, from: number) {
  if (path.includes("坏掉") && !flag("fixed")) throw new Error("Invalid data found when processing input");
  const total = Number((await Bun.$`ffprobe -v error -show_entries format=duration -of csv=p=0 ${path}`.text()).trim());
  const text = await lines(path);
  const step = total / text.length;
  for (const [i, line] of text.entries()) {
    const start = i * step;
    if (start < from) continue;
    // 停住时也报进度，后台才看得到听到哪了
    while (i >= text.length / 2 && flag("hold")) {
      send({ tokens: [], at: start });
      await Bun.sleep(300);
    }
    const tokens = [...line.replace(/[^\p{L}\p{N}]/gu, "")].flatMap((c, k) => [...new TextEncoder().encode(c)].map((b) => [[...BYTES][b], start + k * 0.25]));
    send({ tokens, at: Math.min(total, start + step * 0.9) });
    await Bun.sleep(20);
  }
  send({ done: true, at: total });
}

send({ ready: true });
let rest = "";
for await (const chunk of Bun.stdin.stream()) {
  rest += new TextDecoder().decode(chunk);
  const nl = rest.indexOf("\n");
  if (nl < 0) continue;
  const job = JSON.parse(rest.slice(0, nl));
  rest = rest.slice(nl + 1);
  void listen(job.path, job.from).catch((e) => send({ error: (e as Error).message }));
}
process.exit(0);
