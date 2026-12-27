// 中文当键，和管理后台一样；用词也跟后台一致
const EN = {
  "最小化": "Minimize",
  "关闭": "Close",
  "内容放在哪？": "Where is your library?",
  "选几个文件夹，里面的有声书、视频、电子书会出现在手机上。只读取，不会改动文件。": "Pick the folders to share. Audiobooks, videos and ebooks in them show up on your phone. Files are only read, never changed.",
  "选择文件夹": "Choose folders",
  "再加一个": "Add another",
  "移除 {path}": "Remove {path}",
  "下一步": "Next",
  "先跳过": "Skip for now",
  "以前用过，接着用原来的数据": "I've used it before, keep my data",
  "设一个管理员密码": "Set an admin password",
  "打开管理后台时要用，至少 8 位。": "You'll need it to open the admin console. At least 8 characters.",
  "管理员密码": "Admin password",
  "显示密码": "Show password",
  "隐藏密码": "Hide password",
  "启动": "Start",
  "接下来 Windows 会问一次是否允许更改，点「是」，家里的手机、电视才连得上。": "Windows will ask once whether to allow changes. Choose Yes so phones and TVs at home can connect.",
  "返回": "Back",
  "找到原来的数据了": "Found your data",
  "作品、设备和管理员密码都不变。数据留在原来的位置，请不要移动或删除这个文件夹。": "Titles, devices and the admin password stay as they are. The data stays where it is, so don't move or delete this folder.",
  "如果以前那个黑色窗口还开着，先把它关掉。": "If the old black window is still open, close it first.",
  "正在启动": "Starting",
  "第一次要多等几秒。": "The first start takes a few seconds longer.",
  "请在 Windows 的提示里点「是」，家里的手机、电视才连得上。": "Choose Yes when Windows asks, so phones and TVs at home can connect.",
  "运行中": "Running",
  "家里的手机、电视用这个地址连接": "Phones and TVs at home connect to",
  "还没连上网络，连上后这里会显示地址。": "Not on a network yet. The address will appear here.",
  "复制地址": "Copy address",
  "已复制": "Copied",
  "打开管理后台": "Open admin console",
  "邀请家人": "Invite family",
  "其他设备可能连不上这台电脑。": "Other devices may not connect.",
  "允许连接": "Allow",
  "开机自动启动": "Start with Windows",
  "停止": "Stop",
  "更多": "More",
  "正在停止": "Stopping",
  "已停止": "Stopped",
  "手机、电视现在连不上这台电脑。": "Phones and TVs can't connect right now.",
  "没能启动": "Couldn't start",
  "端口 {port} 被别的程序占用了。": "Port {port} is used by another program.",
  "换成端口 {port}": "Use port {port}",
  "再试一次": "Try again",
  "已经有一个 Tingvia Server 在运行，可能是以前那个黑色窗口。把它关掉再试。": "Another Tingvia Server is already running, maybe the old black window. Close it and try again.",
  "找不到数据文件夹。如果它在移动硬盘上，接好硬盘再试。": "The data folder is missing. If it's on an external drive, connect the drive and try again.",
  "重新设置": "Set up again",
  "服务端程序不见了或打不开，可能被杀毒软件拦下了。请重新安装一次。": "The server program is missing or blocked, maybe by antivirus software. Please install again.",
  "服务意外停了。": "The server stopped unexpectedly.",
  "启动时出错了，日志里有详细原因。": "Something went wrong while starting. The log has the details.",
  "查看日志": "Open logs",
  "端口": "Port",
  "保存": "Save",
  "换端口后，已加入的设备要改用新地址。": "After changing it, devices that already joined need the new address.",
  "重设管理员密码": "Reset admin password",
  "新密码，至少 8 位": "New password, at least 8 characters",
  "已重设，用新密码重新登录后台。": "Done. Sign in to the admin console with the new password.",
  "数据文件夹": "Data folder",
  "日志": "Logs",
  "打开": "Open",
  "版本 {version}": "Version {version}",
  "服务还在运行": "Still running",
  "关掉窗口不影响收听。它在任务栏右下角的图标里，有时收在「^」后面；要停下来，右键图标选「停止服务并退出」。": "Closing the window doesn't interrupt listening. Find the server in the icons at the right end of the taskbar, sometimes behind “^”. To stop it, right-click the icon and choose “Stop Server and Quit”.",
  "知道了": "Got it",
  "这个文件夹太大了，里面有 Tingvia Server 自己的数据。请选里面放书的那个文件夹。": "This folder also contains Tingvia Server's own data. Choose the folder inside it that holds your books.",
  "这个文件夹里没有以前的数据。选旧程序旁边的 data 文件夹。": "There's no earlier data in this folder. Choose the data folder next to the old program.",
  "密码至少 8 位，也不要用 password 这类常见的。": "Use at least 8 characters, and nothing as common as “password”.",
  "没法保存到这台电脑，看看磁盘是不是满了。": "Couldn't save to this computer. Check whether the disk is full.",
  "服务没在运行，启动后再重设。": "The server isn't running. Start it first.",
  "端口是 1 到 65535 的数字。": "The port is a number from 1 to 65535.",
  "没成功，再试一次。": "That didn't work. Try again.",
} as const;

export type Key = keyof typeof EN;

let lang: "zh-CN" | "en" = "en";
export function setLang(l: typeof lang) {
  lang = l;
  document.documentElement.lang = l;
}

export function t(key: Key, vars: Record<string, string | number> = {}): string {
  return (lang === "en" ? EN[key] : key).replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? ""));
}

/** Rust 那边返回的错误代号 */
const ERRORS: Record<string, Key> = {
  too_wide: "这个文件夹太大了，里面有 Tingvia Server 自己的数据。请选里面放书的那个文件夹。",
  no_data: "这个文件夹里没有以前的数据。选旧程序旁边的 data 文件夹。",
  weak_password: "密码至少 8 位，也不要用 password 这类常见的。",
  write_failed: "没法保存到这台电脑，看看磁盘是不是满了。",
  not_running: "服务没在运行，启动后再重设。",
  bad_port: "端口是 1 到 65535 的数字。",
};
export const errorText = (e: unknown) => t(ERRORS[String(e)] ?? "没成功，再试一次。");
