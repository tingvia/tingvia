import { expect, test } from "bun:test";
import { paragraphsOf } from "../src/tts/epub";

test("维基文库：模板生成的页眉和版权说明不念；名字像但不是模板的、别的模板里的照念", () => {
  const html = `<body><section>
    <div id="headerContainer-n15" about="#mwt1" typeof="mw:Transclusion"><table><tr><td>←</td><td>自序</td><td><b>狂人日記</b><br/>作者：<a href="x">魯迅</a></td></tr></table></div>
    <table class="ws-header" about='#mwt3'><tr><td>上一篇</td></tr></table>
    <p about="#mwt9">模板裏的正文。</p><div id="headerContainer"><p>書裏自己的。</p></div><p class="ws-header-like" about="#mwt4">也是正文。</p>
    <div class="licenseContainer licenseBanner" about="#mwt5"><div><p>公有領域。</p></div></div><p>最後一段。</p></section></body>`;
  expect(paragraphsOf(html).paragraphs.map((p) => p.text)).toEqual(["模板裏的正文。", "書裏自己的。", "也是正文。", "最後一段。"]);
});
