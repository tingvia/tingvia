# Privacy Policy / 隐私政策

Effective / 生效日期: 2026-12-23

## English

The Tingvia app and the open-source Tingvia server do not collect your personal information.

- **No accounts, no ads, no analytics SDKs.** The app sends us no usage data. Crash reports reach the developer only if you choose to share them with Apple, and they do not include your content.
- **Your content stays on your devices and servers.** Imported files are stored inside the app. Content on WebDAV, object storage or a Tingvia server is read directly from the address you enter; credentials are kept in the device keychain and never pass through us.
- **iCloud sync** (optional): playback progress, saved titles, reading positions and your server list are stored in the private database of your own iCloud account. Only you can access them; we can't see them.
- **In-app purchases** are handled by Apple. We never receive your payment details; StoreKit only tells the app on your device whether Tingvia Pro is active.
- **Natural voice models**: on iOS and iPadOS 26 or later, the app first downloads them as asset packs hosted by Apple; the system handles that download and Apple's privacy policy applies. On earlier versions, or if that download isn't available, they come from a public model repository (Hugging Face or a mirror), and the request contains only the file address. Speech is synthesized on device and your text never leaves it.
- **Siri and Shortcuts**: titles and authors are provided to the system's speech recognition so it can understand book names; Apple handles this under its own privacy policy.
- **The Tingvia server** is deployed and run by you. It stores only the names and access tokens of devices that have joined, not what anyone listens to.
- **Error log and feedback**: the app keeps a small error log on your device only (the type and code of a failure, the kind of source and the file format — never titles, file names, server addresses or accounts); it is not included in backups. If you email us through Settings → Report a Problem, the app shows you the diagnostic details it would attach — app and system version, device model, language, whether Pro is active, library size, the kinds and number of sources, sync and natural voice status, free space, recent errors — and you can leave them out. Nothing is sent unless you send the email yourself, and we use it only to reply and fix the problem.

Questions: please email support@boracode.dev or open an issue at https://github.com/tingvia/tingvia/issues

## 中文

Tingvia（「听途」）App 和开源的 Tingvia 服务端都不收集你的个人信息。

- **没有账号，没有广告，没有统计 SDK。** App 不向我们发送任何使用数据。崩溃报告只有在你选择与 Apple 共享时才会提供给开发者，其中不含你的内容。
- **你的内容留在你自己的设备和服务器上。** 本机导入的文件存放在 App 里；WebDAV、对象存储、Tingvia 服务器上的内容由 App 直接从你填写的地址读取，账号密码保存在本机钥匙串里，不经过我们。
- **iCloud 同步**（可选）：播放进度、收藏、阅读位置、服务器列表存进你自己 iCloud 账户的私有数据库，只有你能访问，我们看不到。
- **App 内购买**由 Apple 处理。我们拿不到你的付款信息，只通过 StoreKit 在本机确认是否已开通 Tingvia Pro。
- **自然音色模型**：在 iOS / iPadOS 26 及以上，先从 Apple 托管的资源包下载，由系统完成，适用 Apple 的隐私政策；系统版本较低或资源包下载不了时，从公开的模型仓库（Hugging Face 或其镜像）下载，下载请求只包含文件地址。朗读在本机合成，文字不会离开设备。
- **Siri 与快捷指令**：作品名、作者会提供给系统的语音识别，用来听懂你说的书名，由 Apple 按其隐私政策处理。
- **Tingvia 服务端**由你自己部署和管理。它只记录加入设备的名称和访问令牌，不记录收听行为。
- **错误记录与反馈**：App 只在你的设备上保留一小份错误记录（只有失败的类型和编号、来源种类、文件格式，不含作品名、文件名、服务器地址和账号），不进备份。你在「设置 → 反馈问题」里给我们写邮件时，App 会先显示要附上的诊断信息（App 和系统版本、机型、语言、是否开通 Pro、资料库规模、来源的种类和数量、同步和自然音色的状态、剩余空间、最近的错误），你可以不附。只有你自己发出邮件，我们才会收到，而且只用来回复你和修复问题。

如有问题，请发邮件到 support@boracode.dev，或在 GitHub 仓库提交 issue：https://github.com/tingvia/tingvia/issues
