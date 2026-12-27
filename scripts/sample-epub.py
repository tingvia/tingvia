#!/usr/bin/env python3
"""生成示例 EPUB 3（中文、3 章、nav 目录），用于阅读器和朗读测试。
用法：python3 scripts/sample-epub.py <输出.epub> [标题] [fr]      fr：换成一本法文的（不是中文、英文的书会有提醒）"""
import sys
import zipfile
from html import escape

out = sys.argv[1]
title = sys.argv[2] if len(sys.argv) > 2 else "灯塔守夜人"

chapters = [
    ("第一章 · 潮汐", [
        "岛上的人都知道，潮水每天来两次。第一次在清晨，第二次在黄昏。",
        "阿青十二岁那年，第一次跟着父亲去灯塔送油。台阶一共有一百零八级，她数了三遍，每次都数错。",
        "父亲说，数错没关系，只要一直往上走，总会走到顶的。",
        "那天傍晚，她站在灯塔最高处，看见远处的海面上有一条细细的银线。父亲告诉她，那是潮水回来的路。",
    ]),
    ("第二章 · 守夜", [
        "守夜的人要一整晚不睡。阿青学会了泡一壶很浓的茶，学会了听风的方向。",
        "风从北边来的时候，灯罩会嗡嗡作响；风从南边来的时候，窗户会轻轻地抖。",
        "有一回，雾大得什么也看不见。她按父亲教的办法，每隔一分钟拉响一次雾笛。",
        "天亮的时候，一条渔船慢慢靠了岸。船上的老人朝灯塔挥了挥手，什么也没说。",
    ]),
    ("第三章 · 归来", [
        "很多年以后，阿青离开了小岛，去了很远的城市。",
        "城市里没有潮水，也没有雾笛。夜里睡不着的时候，她就在心里数台阶，一级，两级，三级。",
        "后来她终于回到岛上。灯塔已经换了新的灯，不再需要有人守夜了。",
        "可她还是在黄昏的时候爬上了顶。海面上那条银线还在，和她十二岁那年看到的一模一样。",
    ]),
]

french = len(sys.argv) > 3 and sys.argv[3] == "fr"
language = "fr" if french else "zh-CN"
if french:
    chapters = [
        ("Un", [
            "Sur l'île, tout le monde sait que la marée vient deux fois par jour, le matin et le soir.",
            "La petite fille montait les marches du phare avec son père et les comptait à voix haute.",
        ]),
        ("Deux", [
            "Le gardien ne dormait pas de la nuit; il écoutait le vent et préparait un thé très fort.",
            "Au matin, une barque est revenue lentement vers le port, et personne n'a rien dit.",
        ]),
    ]

container = """<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>"""

def chapter_xhtml(i, name, paras):
    # 每段重复三次，让每章有好几页
    body = "\n".join(f"<p>{escape(p)}</p>" for p in paras * 3)
    return f"""<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="{language}" lang="{language}">
<head><title>{escape(name)}</title><link rel="stylesheet" href="style.css"/></head>
<body><section epub:type="chapter" id="c{i}"><h1>{escape(name)}</h1>
{body}
</section></body></html>"""

nav = f"""<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="{language}" lang="{language}">
<head><title>目录</title></head>
<body><nav epub:type="toc" id="toc"><h1>目录</h1><ol>
{"".join(f'<li><a href="ch{i + 1}.xhtml">{escape(c[0])}</a></li>' for i, c in enumerate(chapters))}
</ol></nav></body></html>"""

items = "\n".join(f'<item id="ch{i + 1}" href="ch{i + 1}.xhtml" media-type="application/xhtml+xml"/>' for i in range(len(chapters)))
spine = "\n".join(f'<itemref idref="ch{i + 1}"/>' for i in range(len(chapters)))
opf = f"""<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid" xml:lang="{language}">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:7b0d6c4e-tingvia-sample-epub</dc:identifier>
    <dc:title>{escape(title)}</dc:title>
    <dc:creator>Tingvia 示例</dc:creator>
    <dc:language>{language}</dc:language>
    <meta property="dcterms:modified">2026-10-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="css" href="style.css" media-type="text/css"/>
    {items}
  </manifest>
  <spine>{spine}</spine>
</package>"""

css = "h1 { font-size: 1.5em; margin: 1em 0; } p { text-indent: 2em; line-height: 1.7; margin: 0.6em 0; }"

with zipfile.ZipFile(out, "w") as z:
    # mimetype 必须是第一个文件且不压缩
    z.writestr(zipfile.ZipInfo("mimetype"), "application/epub+zip", compress_type=zipfile.ZIP_STORED)
    z.writestr("META-INF/container.xml", container, compress_type=zipfile.ZIP_DEFLATED)
    z.writestr("OEBPS/content.opf", opf, compress_type=zipfile.ZIP_DEFLATED)
    z.writestr("OEBPS/nav.xhtml", nav, compress_type=zipfile.ZIP_DEFLATED)
    z.writestr("OEBPS/style.css", css, compress_type=zipfile.ZIP_DEFLATED)
    for i, (name, paras) in enumerate(chapters):
        z.writestr(f"OEBPS/ch{i + 1}.xhtml", chapter_xhtml(i + 1, name, paras), compress_type=zipfile.ZIP_DEFLATED)
print(out)
