# 管理后台素材（琥珀藏书室）

- `fonts/`：标题字体，来源和许可见 `fonts/README.md`。
- `*.webp`：纸纹、书布、登录主视觉、空状态插画、页头装饰、藏书票、默认书封底、邀请卡装帧。

插画与材质由 OpenAI Codex 的 image_gen（`gpt-6.1-sol`）按 Tingvia 作者编写的提示词生成，2026 年 11 月；
原件和提示词留在作者的私有设计目录里，这里是 `scripts/admin-assets.py` 裁切、缩放、转 WebP 后的成品。
在还没有原件时，`paper-*`、`linen-*` 是这个脚本用噪声合成的替身。

这些图片随 Tingvia 服务端一起分发，**不适用**仓库代码的 AGPL-3.0：
Tingvia 作者在适用法律允许的范围内放弃对它们的权利（[CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)）。
AI 生成的图片在部分法域可能本来就不受著作权保护。
