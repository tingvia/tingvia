# 给假听写（fake-asr.ts）放好占位的模型文件，服务端就不会去下载。用法：. fake-asr-setup.sh; fake_asr_models <服务端目录> <数据目录>
fake_asr_models() {
  (cd "$1" && bun -e '
    import { mkdirSync, writeFileSync } from "node:fs";
    import { dirname, join } from "node:path";
    import { installedPath } from "./src/tts/builtin";
    import { runtimeFile } from "./src/tts/builtin-files";
    import { SPEECH_MODELS, VAD_FILE } from "./src/follow/model-files";
    const dir = join(process.argv.at(-1)!, "tts-engine");
    for (const f of [runtimeFile(`${process.platform}-${process.arch}`)!, VAD_FILE, ...SPEECH_MODELS.zh.files, ...SPEECH_MODELS.en.files]) {
      const p = installedPath(dir, f);
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, "");
    }' "$2")
}
