import type { Context } from "hono";

/**
 * 返回给人看的文字（接口报错的 message、媒体库状态说明等）的中英双语。
 *
 * 中文是源语言：代码里照旧写中文原文，它就是词条的键，下面的表给出英文；插值用 `{name}` 占位。
 * 键和参数都有类型检查：写了表里没有的中文、或少传 / 多传参数，typecheck 会报错。
 *
 *   apiError(c, 404, "not_found", "作品不存在")
 *   apiError(c, 400, "invalid_request", "新密码最多 {max} 位", { max: 256 })
 *   t(langOf(c), "未命名设备")
 *
 * 不在请求里产生的文字（媒体库扫描、监听）用 msg() 先记下键和参数，响应时再按请求语言 render()；
 * 要存进数据库的用 encodeMsg() 存成 JSON，读出来用 renderStored()。
 *
 * 新增文字：在 EN 里加一行「中文: 英文」。英文用句子大小写，术语沿用 admin/src/i18n/en.ts 里已有的译法。
 */
const EN = {
  // ── 通用 ──
  请求体太大: "Request body is too large",
  服务器内部错误: "Internal server error",
  请求格式不对: "Malformed request",
  "字段 {field} 的类型不对": "Field {field} has the wrong type",
  接口不存在: "Not found",
  请求体为空: "Request body is empty",
  "尝试过于频繁，请稍后再试": "Too many attempts. Try again later.",

  // ── 鉴权 ──
  需要设备令牌: "A device token is required",
  设备令牌无效或已被吊销: "The device token is invalid or has been revoked",
  请先登录: "Please sign in first",
  "缺少 X-Tingvia-Admin 请求头": "Missing X-Tingvia-Admin header",
  请求不是从本站页面发出的: "The request did not come from this site",
  "尝试过于频繁，请 15 分钟后再试": "Too many attempts. Try again in 15 minutes.",
  "登录尝试过于频繁，请稍后再试": "Too many sign-in attempts. Try again later.",
  密码错误: "Incorrect password",
  当前密码错误: "Current password is incorrect",
  "新密码至少 8 位": "New password must be at least 8 characters",
  "新密码最多 {max} 位": "New password can be at most {max} characters",

  // ── 加入 / 配对 ──
  缺少邀请码: "Missing invite code",
  "邀请码无效、已过期或已用完": "The invite code is invalid, expired, or used up",
  "服务器不允许设备配对新设备，请让管理员在后台生成邀请码":
    "This server doesn't allow devices to pair new devices. Ask the admin to create an invite code.",
  未命名设备: "Unnamed device",
  浏览器: "Browser",
  "浏览器 · {browser}": "Browser · {browser}",
  "由 {device} 配对": "Paired by {device}",
  // 网页扫码登录
  缺少参数: "Missing parameters",
  "这台服务器不需要加入，直接打开就能收听": "This server is open to everyone. No need to join.",
  "服务器不允许扫码登录，请输入管理员给的邀请码": "This server doesn't allow QR code sign-in. Enter the invite code from the admin.",
  "二维码已过期，请在网页上刷新后重扫": "The QR code has expired. Refresh it on the web page and scan again.",
  "maxUses 需为正整数": "maxUses must be a positive integer",
  "expiresInHours 需大于 0": "expiresInHours must be greater than 0",
  邀请不存在: "Invite not found",

  // ── 设置 ──
  名称不能为空: "Name can't be empty",
  未知访问模式: "Unknown access mode",
  "devicePairing 需为布尔值": "devicePairing must be a boolean",
  "地址需以 http:// 或 https:// 开头": "Address must start with http:// or https://",
  "lanUrls 需为数组": "lanUrls must be an array",
  "局域网地址格式不对：{url}（如 http://192.168.1.10:8080）": "Invalid local network address: {url} (e.g. http://192.168.1.10:8080)",

  // ── 作品、集、资源 ──
  作品不存在: "Title not found",
  没有封面: "No cover",
  资源不存在: "File not found",
  集不存在: "Episode not found",
  没有这个隐藏的作品: "No such hidden title",
  "这部作品所在的媒体库已经删除，无法恢复": "The library this title belonged to has been removed, so it can't be restored",
  "没能恢复：{reason}": "Couldn't restore: {reason}",
  媒体库里找不到这部作品的文件: "The title's files aren't in the library",
  扫描没有完成: "The scan didn't finish",
  "媒体库作品的集和资源由文件夹决定，请直接修改媒体目录里的文件":
    "Episodes and files of a library title come from its folder. Change the files in the media folder instead.",
  "封面仅支持 JPEG / PNG / WebP": "Covers must be JPEG, PNG, or WebP",
  标题不能为空: "Title can't be empty",
  未知作品类型: "Unknown title type",
  "tags 需为字符串数组": "tags must be an array of strings",
  "seriesName 需为字符串": "seriesName must be a string",
  "seriesIndex 需为数字": "seriesIndex must be a number",
  "需要 ids 数组": "ids must be an array",
  "ids 需为字符串数组": "ids must be an array of strings",
  "缺少 fileName": "Missing fileName",
  "未知 role": "Unknown role",
  "本集已有 primary 资源，请先修改原资源的 role": "This episode already has a main file. Change that file's role first.",

  // ── 首页运营 ──
  请选择一部作品: "Choose a title",
  "推荐语最多 {max} 字": "Featured blurb can be at most {max} characters",
  推荐不存在: "Featured item not found",
  时间格式不对: "Invalid time format",
  结束时间要晚于开始时间: "End time must be after start time",
  "标题最多 {max} 字": "Title can be at most {max} characters",
  正文格式不对: "Invalid body",
  "正文最多 {max} 字": "Body can be at most {max} characters",
  链接的作品不存在: "The linked title doesn't exist",
  公告不存在: "Announcement not found",
  "withdrawn 需为布尔值": "withdrawn must be a boolean",

  // ── 媒体库 ──
  缺少目录: "Missing folder",
  "{path}：{reason}": "{path}: {reason}",
  媒体库不存在: "Library not found",
  无法读取这个目录: "Can't read this folder",
  "找不到目录 {path}，请核对服务器上的实际路径和存储卷": "Folder {path} wasn't found. Check its actual path and volume on the server.",
  "服务无权读取 {path}，请检查共享文件夹和子目录的权限": "The service can't read {path}. Check the shared folder and subfolder permissions.",
  "请在环境变量 TINGVIA_LIBRARIES 中修改这个目录": "Change this folder in the TINGVIA_LIBRARIES environment variable.",
  "扫描正在进行，请等扫描结束再修改目录": "Wait for the scan to finish before changing the folder.",
  "这个媒体库来自环境变量 TINGVIA_LIBRARIES，要删除请修改环境变量":
    "This library comes from the TINGVIA_LIBRARIES environment variable. Change the variable to remove it.",
  "作品层级需为 1～5 的整数": "Folder levels must be a whole number from 1 to 5",
  需要绝对路径: "An absolute path is required",
  "不能是数据目录，也不能和数据目录互相包含": "Can't be the data directory, inside it, or contain it",
  "和媒体库 {path} 互相包含": "Overlaps with library {path}",
  // 扫描状态（存进 libraries.status_message，响应时按语言生成）
  "扫描出错：{error}": "Scan failed: {error}",
  "媒体库已删除，扫描中止": "The library was removed, so the scan stopped",
  // 旧版本存进数据库的状态说明，仍要能翻译
  "目录是空的（可能是磁盘没挂上或权限变了），这次不做改动":
    "The folder is empty (the disk may not be mounted, or permissions changed). Nothing was changed this time.",
  "目录是空的（可能是磁盘没挂上或权限变了），确认后才会删除":
    "The folder is empty (the disk may not be mounted, or permissions changed). Its titles will be removed only after you confirm.",
  "有 {missing} 个文件不见了（共 {total} 个），确认后才会删除":
    "{missing} of {total} files are missing. They'll be removed only after you confirm.",
  不是目录: "Not a folder",
  目录不存在或无法访问: "The folder doesn't exist or can't be accessed",
  "无法读取 {paths}（检查权限），这次不做改动": "Can't read {paths} (check permissions). Nothing was changed this time.",
  "无法读取 {paths} 等 {count} 处（检查权限），这次不做改动":
    "Can't read some locations, including {paths} ({count} in total). Check permissions. Nothing was changed this time.",
  "{path} 在扫描途中断开了，没扫完的下次再继续": "{path} was disconnected during the scan. The rest will be picked up next time.",
  "有 {count} 个文件读不了（检查权限和磁盘），下次扫描会再试": "Files that couldn't be read: {count}. Check permissions and the disk. They'll be tried again on the next scan.",
  // ── 生成有声版（README「生成有声版」）──
  这台服务器: "This server",
  "内置语音不支持这种处理器或系统（{platform}）": "The built-in voices don't support this processor or system ({platform})",
  "内存不够：内置语音要求至少 2 GB 内存": "Not enough memory: the built-in voices need at least 2 GB",
  "下载语音模型失败：{error}": "Couldn't download the voice model: {error}",
  "下载 ffmpeg 失败：{error}": "Couldn't download ffmpeg: {error}",
  "没有这个声音：{voice}": "No such voice: {voice}",
  "内置语音出错：{error}": "The built-in voices had an error: {error}",
  语音服务不存在: "Speech service not found",
  未知的语音服务类型: "Unknown speech service type",
  请选择声音: "Choose a voice",
  任务不存在: "Job not found",
  这份文档已经有一个进行中的任务: "This document already has a job in progress",
  这个资源没有时间轴: "This file has no timeline",
  生成的有声版不能修改用途和进度组: "The role and progress group of a generated audiobook can't be changed",
  "只能为 EPUB 生成有声版": "Audiobooks can only be generated from EPUB files",
  "只有作品的电子书能转成有声书，请先把这份 EPUB 设成电子书": "Only the title's ebook can be turned into an audiobook. Set this EPUB as the ebook first.",
  "这部作品已经有自己的音频或视频，不用转成有声书": "This title already has its own audio or video, so there's no need to turn it into an audiobook",
  "转好的章跟着有声书一起管理，不能单独修改": "Generated chapters are managed together with the audiobook and can't be changed one by one",
  这部作品里没有这份文档: "This title doesn't have that document",
  这部作品里没有这一集: "This title doesn't have that episode",
  只能归到有音频或视频的一集: "A document can only be attached to an episode that has audio or video",
  "这本电子书已经转成有声书，要改请先删除有声书": "This ebook has been turned into an audiobook. Delete the audiobook first to change this.",
  "place 需为 book、work 或 episode": "place must be book, work or episode",
  "读不了这个 EPUB：{error}": "Can't read this EPUB: {error}",
  "这个 EPUB 里没有可朗读的文字": "This EPUB has no text to read aloud",
  "这本电子书有加密，打不开": "This ebook is protected (encrypted) and can't be opened",
  "服务端没有安装 ffmpeg，无法合并音频。Docker 镜像已自带；其他部署方式请先安装 ffmpeg（或用 TINGVIA_FFMPEG 指定路径）":
    "ffmpeg isn't installed on the server, so the audio can't be merged. The Docker image includes it; for other setups, install ffmpeg first (or point TINGVIA_FFMPEG to it).",
  "语音服务已经删除，请重新生成": "The speech service was deleted. Generate again with another one.",
  文档已经删除: "The document was deleted",
  "任务的中间文件丢了，请重新生成": "The job's working files are missing. Generate again.",
  "生成失败：{error}": "Generation failed: {error}",
  任意一台电脑: "Any computer",
  自动选择: "Automatic",
  "在等电脑「{name}」": "Waiting for the computer “{name}”",
  "电脑「{name}」已经断开，请换一台": "The computer “{name}” was removed. Choose another one.",
  这台电脑不在线: "This computer isn't connected",
  "有一句领了 {n} 次都没有交回来：{text}": "A sentence was handed out {n} times and never came back: {text}",
  "电脑交回的声音不对：{error}": "The computer sent back unusable audio: {error}",
  "电脑合成失败：{error}": "The computer couldn't make the audio: {error}",
  没有这台电脑: "Computer not found",
  "电脑太多了（最多 {max} 台），请先断开不用的": "Too many computers (up to {max}). Remove the ones you don't use first.",
  请先添加一台电脑: "Add a computer first",
  "这台电脑还没有连上来过，不知道它有哪些声音": "This computer hasn't connected yet, so its voices aren't known",
  语音服务没有可用的声音: "The speech service has no voices",
  "语音服务没有响应（超过 {seconds} 秒）": "The speech service didn't respond (over {seconds} seconds)",
  "连不上语音服务：{error}": "Can't reach the speech service: {error}",
  "Key 不对或没有权限（{status}）：{detail}": "The key is wrong or lacks permission ({status}): {detail}",
  "语音服务的额度用完了：{detail}": "The speech service is out of credit: {detail}",
  "请求太频繁，语音服务限流了：{detail}": "Too many requests; the speech service is rate limiting: {detail}",
  "地址或模型不对（404）：{detail}": "Wrong address or model (404): {detail}",
  "语音服务出错（{status}）：{detail}": "The speech service had an error ({status}): {detail}",
  "语音服务拒绝了请求（{status}）：{detail}": "The speech service rejected the request ({status}): {detail}",
  语音服务返回了空的音频: "The speech service returned empty audio",
  "语音服务返回的内容不对：{error}": "The speech service returned an unexpected response: {error}",

  // ── 文字跟着录音走 ──
  "「文字跟着录音走」不支持这种处理器或系统（{platform}）": "Follow along doesn't support this processor or system ({platform})",
  "内存不够：「文字跟着录音走」要求至少 2 GB 内存": "Not enough memory: Follow along needs at least 2 GB of memory",
  "下载模型失败：{error}": "Couldn't download the model: {error}",
  "出错了，详细原因在服务端日志里": "Something went wrong. The server log has the details",
  "这个 EPUB 打不开，可能已经损坏，或者文件不在了": "This EPUB can't be opened. It may be damaged or missing",
  "找不到这个录音文件，可能移走了，或者磁盘没有连上": "This recording can't be found. It may have been moved, or its disk isn't connected",
  服务端没有权限读这个录音文件: "The server isn't allowed to read this recording",
  "这个录音读到一半断了，文件可能不完整，或者磁盘断开了": "Reading this recording stopped partway. The file may be incomplete, or its disk was disconnected",
  这个文件里没有声音: "This file has no sound",
  服务端不支持这个录音的格式: "The server doesn't support this recording's format",
  "这个录音文件打不开，可能已经损坏": "This recording can't be opened. It may be damaged",
  "听写程序启动不了，详细原因在服务端日志里": "The listening program couldn't start. The server log has the details",
  "听这个录音时太久没有反应，已经停下，可以再试一次": "Listening to this recording stopped responding, so it was stopped. You can try again",
  "听写程序中途退出了，可能是内存不够，可以再试一次": "The listening program quit partway, possibly because memory ran out. You can try again",
  "这个录音和电子书对不上，没有启用": "This recording doesn't match the ebook, so it isn't used",
  这个录音里没有听到说话: "No speech was heard in this recording",
  这部作品还没有电子书: "This title has no ebook yet",
  "电子书不是 EPUB，文字没法跟着录音走": "The ebook isn't an EPUB, so the text can't follow the recording",
  这部作品没有自己的录音: "This title has no recording of its own",
  现在只支持中文和英文的书: "Only books in Chinese and English are supported for now",
  "服务端没有安装 ffmpeg，听不了录音。请先安装 ffmpeg（或用 TINGVIA_FFMPEG 指定路径）": "ffmpeg isn't installed on the server, so it can't listen to recordings. Install ffmpeg first (or point TINGVIA_FFMPEG to it).",

  // ── Agent ──
  请选择用的是哪种助手: "Choose which assistant you use",
  未知的权限: "Unknown permission",
  "接入的 Agent 太多了（最多 {max} 个），请先断开不用的": "Too many connected agents (the limit is {max}). Remove ones you no longer use first.",
  没有这个接入: "Connection not found",
  没有这批改动: "Batch of changes not found",
  "这本电子书已经配给了有声书，不用再转": "This ebook is already paired with an audiobook, so it doesn't need converting",
  没有配对的电子书: "This title has no paired ebook",
  请选择一本电子书: "Choose an ebook",
  选的电子书已经不在了: "The ebook you chose is no longer there",
  这份文件不在选的电子书里: "That file isn't part of the ebook you chose",
  选的作品里没有电子书: "The title you chose has no ebook",
  "选的作品里有好几份文档，请选哪一份是电子书": "The title you chose has several documents. Choose which one is the ebook.",
  不能和自己配对: "A title can't be paired with itself",
  "这部作品没有自己的音频或视频，不能配电子书": "This title has no audio or video of its own, so it can't be paired with an ebook",
  "这部作品已经配了电子书，要换先取消配对": "This title already has a paired ebook. Unpair it first to use another.",
  这部作品自己已经有电子书了: "This title already has an ebook of its own",
  "《{title}》自己有音频或视频，只有纯电子书才能配": "“{title}” has audio or video of its own. Only a title with nothing but documents can be paired.",
  "《{title}》已经配给别的作品了": "“{title}” is already paired with another title",
  "《{title}》转成过有声书或正在转，配了就听不到了；要配先删除有声书或取消":
    "“{title}” has been made into an audiobook or is being converted, and pairing would hide that audio. Delete the audiobook or cancel the conversion first.",

  // 监听状态
  "监听中断：{error}，只靠定时扫描": "Watching stopped: {error}. Relying on scheduled scans only.",
  "监听不可用：{error}，只靠定时扫描": "Watching isn't available: {error}. Relying on scheduled scans only.",
} as const satisfies Record<string, string>;

export type Lang = "zh" | "en";
export type MsgKey = keyof typeof EN;
/** 插值参数；数组按语言用「、」或「, 」连起来 */
export type Param = string | number | readonly string[];

/** 从 "a {x} b {y}" 取出 "x" | "y" */
type Slots<S extends string> = S extends `${string}{${infer P}}${infer Rest}` ? P | Slots<Rest> : never;
/** 没有占位的词条不收参数，有占位的必须给齐 */
export type ParamsArg<K extends MsgKey> = [Slots<K>] extends [never] ? [] : [params: Record<Slots<K>, Param>];

/**
 * 从 Accept-Language 判断语言：按 q 值取第一个（q 相同保持原顺序，q=0 表示不要），
 * `zh` 开头用中文，其他或没带用英文。
 */
export function langFromHeader(header: string | null | undefined): Lang {
  if (!header) return "en";
  let best: { tag: string; q: number } | null = null;
  for (const part of header.split(",")) {
    const [tag = "", ...attrs] = part.trim().split(";");
    if (!tag.trim()) continue;
    const qAttr = attrs.map((a) => a.trim()).find((a) => a.startsWith("q="));
    const q = qAttr ? Number(qAttr.slice(2)) : 1;
    if (!(q > 0)) continue;
    if (!best || q > best.q) best = { tag: tag.trim(), q };
  }
  return best && /^zh(-|$)/i.test(best.tag) ? "zh" : "en";
}

/** 这次请求的语言 */
export function langOf(c: Context): Lang {
  return langFromHeader(c.req.header("accept-language"));
}

function format(template: string, lang: Lang, params?: Readonly<Record<string, Param>>): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (all, name: string) => {
    const v = params[name];
    if (v == null) return all;
    return typeof v === "object" ? v.join(lang === "zh" ? "、" : ", ") : String(v);
  });
}

/** 取词条：中文原文就是键 */
export function t<K extends MsgKey>(lang: Lang, key: K, ...[params]: ParamsArg<K>): string {
  return translate(lang, key, params);
}

/** t() 不带参数类型检查的版本，给已经检查过参数的包装函数（apiError 的重载）用 */
export function translate(lang: Lang, key: MsgKey, params?: Readonly<Record<string, Param>>): string {
  return format(lang === "zh" ? key : EN[key], lang, params);
}

/** 记下来、之后再按语言生成的文字（扫描状态、校验函数的返回值） */
export class Msg {
  private constructor(
    readonly key: MsgKey,
    readonly params?: Readonly<Record<string, Param>>,
  ) {}

  static of<K extends MsgKey>(key: K, ...[params]: ParamsArg<K>): Msg {
    return new Msg(key, params);
  }

  render(lang: Lang): string {
    return translate(lang, this.key, this.params);
  }

  /** 存进数据库的形式：{"key":"…","params":{…}} */
  encode(): string {
    return JSON.stringify(this.params ? { key: this.key, params: this.params } : { key: this.key });
  }

  /**
   * 从数据库读回。老版本存的是中文原文、或词条后来改了键：原样返回文字（用存下来的参数填占位）。
   * 状态说明每次扫描都会重写，键改了也只影响到下次扫描为止。
   */
  static decode(stored: string): Msg | string {
    try {
      const v = JSON.parse(stored) as { key?: unknown; params?: unknown };
      if (typeof v?.key !== "string") return stored;
      const params = v.params && typeof v.params === "object" ? (v.params as Record<string, Param>) : undefined;
      // 0.13.0 和更早的版本存下的写着「合成来源」，后来改叫「语音服务」
      const key = v.key.replaceAll("合成来源", "语音服务");
      if (Object.hasOwn(EN, key)) return new Msg(key as MsgKey, params);
      return format(v.key, "zh", params);
    } catch {
      return stored;
    }
  }
}

export const msg = Msg.of;

/** 存在数据库里的文字（encode() 的结果，或老版本的纯文字）按语言生成 */
export function renderStored(lang: Lang, stored: string | null): string | null {
  if (stored == null) return null;
  const m = Msg.decode(stored);
  return typeof m === "string" ? m : m.render(lang);
}
