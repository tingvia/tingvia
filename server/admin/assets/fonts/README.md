# 管理后台标题字体

| 文件 | 来源 | 许可 |
| --- | --- | --- |
| `tingvia-song.woff2` | [霞鹜新致宋 LXGW Neo ZhiSong](https://github.com/lxgw/LxgwNeoZhiSong) v1.071 的子集 | IPA Font License v1.0（`LICENSE-IPA.md`） |
| `cormorant-garamond.woff2` | [Cormorant Garamond](https://github.com/google/fonts/tree/main/ofl/cormorantgaramond)（可变字重）的子集 | SIL Open Font License 1.1（`OFL-Cormorant.txt`） |

两份都由 `scripts/admin-assets.py font` 用 fonttools 生成：

- **Tingvia Song**：保留 GB2312 的 6763 个汉字与符号、ASCII、常用标点，以及后台源码里出现的所有字，转成 WOFF2。
  IPA 许可第 3 条要求衍生字体（裁剪也算）不能沿用原字体名，所以字体内部名称和文件名都改成了 Tingvia Song；
  本衍生字体仍按 IPA Font License v1.0 授权。
- **Cormorant Garamond**：保留拉丁基本、拉丁补充和常用标点。

换回原版字体：从上面的链接下载 `LXGWNeoZhiSong.ttf` 和 `CormorantGaramond[wght].ttf`，
运行 `uv run --with fonttools --with brotli python scripts/admin-assets.py font <LXGWNeoZhiSong.ttf> <CormorantGaramond[wght].ttf>` 重新生成；
或者直接把原版 TTF 放到这个目录，把 `admin/src/app.css` 里 `@font-face` 的 `src` 指向它。
