import type { RemoteFile } from "../tts/builtin-files";

// 听写用的模型：第一次用时下到 dataDir/tts-engine（和内置语音一起，运行库也共用），锁定版本并核对校验值。
//   中文 Zipformer CTC（k2-fsa / csukuangfj，Apache-2.0）
//   英文 Parakeet TDT-CTC 110M（NVIDIA，CC-BY-4.0，转成 ONNX 并量化）。官方转换版只在 GitHub 发布成 tar.bz2，
//     这里用的是 Hugging Face 上逐字节相同的一份（校验值和官方压缩包里的文件一致）
//   停顿检测 Silero VAD（MIT）

const hf = (repo: string, commit: string, file: string) => [`https://huggingface.co/${repo}/resolve/${commit}/${file}`, `https://hf-mirror.com/${repo}/resolve/${commit}/${file}`];
const file = (dir: string, repo: string, commit: string) => (path: string, size: number, hash: string): RemoteFile => ({ path: `${dir}/${path}`, size, hash, algorithm: "sha256", urls: hf(repo, commit, path) });

const zh = file("zipformer-ctc-zh-2025-07-03", "csukuangfj/sherpa-onnx-zipformer-ctc-zh-int8-2025-07-03", "824c678e9b80f301110e3ea8cee9819a7994c049");
const en = file("parakeet-ctc-110m-en", "VocaHQ/sherpa-onnx-nemo-parakeet-tdt-ctc-110m-en-int8", "43869f73831659dd8b0ccee617ee42474b7aa974");

export const VAD_FILE = file("silero-vad", "csukuangfj/vad", "fba88cd2e921609e7675c3aaf51e0b9b295da4bc")("silero_vad.onnx", 1807522, "a35ebf52fd3ce5f1469b2a36158dba761bc47b973ea3382b3186ca15b1f5af28");

export const SPEECH_MODELS = {
  zh: {
    /** 给人看的名字，也写进结果的版本：换了模型就重新听 */
    name: "Zipformer CTC zh (2025-07-03)",
    dir: "zipformer-ctc-zh-2025-07-03",
    files: [zh("tokens.txt", 13366, "6fed8c6c248516f38e7faa19404b57413e8ce259f1cbc1fa4aebc86eac32fdfd"), zh("model.int8.onnx", 367074356, "e291b9c468b651e2697caa09bc684326c3addc6a019e78eb537cfd1a8248ca07")],
  },
  en: {
    name: "NVIDIA Parakeet 110M CTC en",
    dir: "parakeet-ctc-110m-en",
    files: [en("tokens.txt", 9953, "450e56bd2f036fe5b6aa821865838cc5aa9d8b0106134ce9a9ba0664abe6cd10"), en("model.int8.onnx", 131652171, "9177a9146cf32ee0cc8152276ef95116f312018d316be37ccf57f7efea81fc1a")],
  },
} satisfies Record<"zh" | "en", { name: string; dir: string; files: RemoteFile[] }>;
