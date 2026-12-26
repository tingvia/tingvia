// 内置语音（这台服务器自己合成）要下载的文件：第一次用时下到 dataDir/tts-engine，全部锁定版本并核对校验值。
// 模型：Kokoro v1.1-zh（Apache-2.0，中英文）；运行库：sherpa-onnx（Apache-2.0）；espeak-ng 的英文发音数据（GPL-3.0）；ffmpeg 静态构建（GPL-3.0）。
// sherpa-onnx 停在 1.13.x：2.x 去掉了 espeak，词典里没有的英文词（人名、品牌）会直接跳过不念。

export type RemoteFile = { path: string; size: number; hash: string; algorithm: "sha256" | "sha512"; urls: string[] };

const REPO = "csukuangfj/kokoro-multi-lang-v1_1/resolve/423bfb9ccd6a66115a76602a9630ffea265ae176";
const model = (path: string, size: number, hash: string): RemoteFile => ({
  path: `kokoro-v1.1-zh/${path}`,
  size,
  hash,
  algorithm: "sha256",
  urls: [`https://huggingface.co/${REPO}/${path}`, `https://hf-mirror.com/${REPO}/${path}`],
});

/** 用 fp32：在 N100 上比 int8 快一倍多（int8 的算子没有加速） */
export const MODEL_FILES: RemoteFile[] = [
  model("tokens.txt", 1111, "931ab2df2400cd65d580a22402024c2347ced8ae9ea300e545144b1aacc48e14"),
  model("date-zh.fst", 59154, "eb8aa079ae3cb81d8f4404992f39d61a0cb990947512b5b8d1e54d1f6980e718"),
  model("number-zh.fst", 64482, "743f402181fcfebf76cc2f0546b71fa26476e626fbe4e460fb7b4c3a7a8bd5bd"),
  model("phone-zh.fst", 88630, "1ac2b6fa56b1442320c4de7db08353bab8963a2b57f365eebcdd3a2d3562f8d7"),
  model("espeak-ng-data/phontab", 55796, "886f3fa402cb0ba73d483aa8ad000af47a6b7cc06293c75a97913fba68a530f6"),
  model("espeak-ng-data/phonindex", 39074, "3ca7b8fa3b42624e4b0f152707e7a39245fce569aa99ea47c055d9e622fcf0c4"),
  model("espeak-ng-data/phondata", 550424, "4e0288957874029a8c3c9f41a8f517ad4bf18127046decbdd4b9d1d6807ce3a3"),
  model("espeak-ng-data/intonations", 2040, "3f8af65fd3eda9759a10f021d61361c120871f463515229c925995c7f90918cc"),
  model("espeak-ng-data/en_dict", 166944, "71bd330ba8a2e3e8076e631508208ef49449d6147c17b7bd2b4b1e1468292e35"),
  model("espeak-ng-data/lang/gmw/en-US", 257, "41534c2a22df5dd4f1052ff9e1a33a3ea7bff5a26b5c02bdad5ba8ddb7524704"),
  model("espeak-ng-data/lang/gmw/en", 140, "4605d5330801de3641c6e366d15f129ea1f5ffbce8722642aba01ace07ab9c83"),
  model("lexicon-zh.txt", 2120131, "fea060803db3e59193987f1a3436f56917bda09f3b3595b6588e46ae60cebf93"),
  model("lexicon-us-en.txt", 5956885, "7daaab53a181be9885b853a8582bf1838186317e5dadacbcef9c426d6fa0da14"),
  model("voices.bin", 53790720, "e64a5a581d8c2a350d848f51c3121657cd83aa07ed6109172177345874a7244c"),
  model("model.onnx", 325561476, "99db0bc8fd0c5033d249fe922db16768b71b4a6b26cfd93d206fbf66c76efb5f"),
];

const RUNTIME_VERSION = "1.13.8";
/** npm 包 sherpa-onnx-<平台>：校验值是 npm 的 integrity（sha512） */
const RUNTIMES: Record<string, [pkg: string, size: number, sha512: string]> = {
  "linux-x64": ["linux-x64", 11_089_653, "6plnhjagsSeTntCgnlag86hWbs/uZE9Crms1LgOb68/1nKsIQjMd+WG519m+aPwT6TrsBOiEMzrx41t8sL5L5g=="],
  "linux-arm64": ["linux-arm64", 13_910_679, "Tlg7a70b/Wge3OF8IgTHF9jhSVCsLyKQKhwc4BsJ5A+dL/SrFtGBjzuHp4XeLhiiOT7afCxX5PdSn/D4c8Lnuw=="],
  "win32-x64": ["win-x64", 8_894_875, "oZF1c9VPOKtMwn83Bboc5XSWL+76BRoyB3eUuVnCknBKxwSULZU2Foia9VHWzU+n4I12rPsP6z6H9Rp1hD9o8g=="],
  "darwin-arm64": ["darwin-arm64", 10_047_754, "FPNgJMgnWVl/KhRTIhG3KL3A4Om63Rn4YKXc9/uHY7SzLcvqLJLc/h7UBWJwduXvv7K18t5NpxHR6XgXn4sjWw=="],
  "darwin-x64": ["darwin-x64", 11_191_481, "7BLRpjM6w4f9W46/nmkmq8lEKUayhebvcpslCVQ+6QN2uReYlZEMDZlSpXMjme+hUFrPfRz8P3UNq8ep/4d19g=="],
};

/** 运行库的 npm 包；下好后解开到同名目录（去掉 .tgz）。没有这个平台的返回 null */
export function runtimeFile(platform: string): RemoteFile | null {
  const r = RUNTIMES[platform];
  if (!r) return null;
  const name = `sherpa-onnx-${r[0]}`;
  const file = `${name}-${RUNTIME_VERSION}.tgz`;
  return {
    path: file,
    size: r[1],
    hash: r[2],
    algorithm: "sha512",
    urls: [`https://registry.npmjs.org/${name}/-/${file}`, `https://registry.npmmirror.com/${name}/-/${file}`],
  };
}

const FFMPEGS: Record<string, [size: number, sha256: string]> = {
  "linux-x64": [29354986, "bfe8a8fc511530457b528c48d77b5737527b504a3797a9bc4866aeca69c2dffa"],
  "linux-arm64": [25568691, "754a678672298bc68156adff58aa7385a592c2b30b1d0ae8750c45c915c4bac0"],
  "win32-x64": [29581307, "8883a3dffbd0a16cf4ef95206ea05283f78908dbfb118f73c83f4951dcc06d77"],
  "darwin-arm64": [19246198, "8923876afa8db5585022d7860ec7e589af192f441c56793971276d450ed3bbfa"],
  "darwin-x64": [25296431, "929b375c1182d956c51f7ac25e0b2b0411fb01f6f407aa15c9758efeb4242106"],
};

/** 系统里没有 ffmpeg 时下载的静态构建（gzip 压着的单个可执行文件） */
export function ffmpegFile(platform: string): RemoteFile | null {
  const f = FFMPEGS[platform];
  if (!f) return null;
  const name = `ffmpeg-${platform}.gz`;
  return {
    path: name,
    size: f[0],
    hash: f[1],
    algorithm: "sha256",
    urls: [
      `https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/${name}`,
      `https://registry.npmmirror.com/-/binary/ffmpeg-static/b6.1.1/${name}`,
    ],
  };
}

type BuiltinVoice = { id: string; sid: number; language: "zh" | "en"; gender: "female" | "male"; zh: string; en: string };
const v = (id: string, sid: number, zh: string, en: string): BuiltinVoice => ({
  id,
  sid,
  language: id[0] === "z" ? "zh" : "en",
  gender: id[1] === "f" ? "female" : "male",
  zh,
  en,
});

/** 声音：sid 是模型里的编号；中文声音和 App 里的自然音色是同一批，名字也一样 */
export const BUILTIN_VOICES: BuiltinVoice[] = [
  v("zf_086", 50, "知微 · 清晰从容", "Zhiwei · Clear"),
  v("zf_001", 3, "兰心 · 温柔", "Lanxin · Soft"),
  v("zf_024", 17, "素言 · 沉静", "Suyan · Calm"),
  v("zf_002", 4, "晚晴 · 柔和", "Wanqing · Gentle"),
  v("zf_049", 32, "文君 · 亲切", "Wenjun · Friendly"),
  v("zf_075", 42, "清宁 · 清冷", "Qingning · Cool"),
  v("zf_038", 23, "若溪 · 舒缓", "Ruoxi · Serene"),
  v("zf_087", 51, "小芸 · 明亮", "Xiaoyun · Lively"),
  v("zm_009", 58, "怀川 · 温润", "Huaichuan · Warm"),
  v("zm_029", 68, "松年 · 低沉", "Songnian · Deep"),
  v("zm_010", 59, "远山 · 厚重", "Yuanshan · Rich"),
  v("zm_055", 81, "北辰 · 稳重", "Beichen · Steady"),
  v("zm_089", 96, "致远 · 知性", "Zhiyuan · Clear"),
  v("zm_081", 94, "明远 · 明朗", "Mingyuan · Bright"),
  v("af_maple", 0, "Maple · 美式", "Maple · American"),
  v("af_sol", 1, "Sol · 美式", "Sol · American"),
  v("bf_vale", 2, "Vale · 英式", "Vale · British"),
];
