// 生成带目录、多页中文正文的示例 PDF（字体嵌入，文字可提取，用于阅读器和朗读测试）。
// 用法：xcrun swift scripts/sample-pdf.swift <输出.pdf> [标题]
import AppKit
import CoreText
import PDFKit

let args = CommandLine.arguments
let out = URL(fileURLWithPath: args[1])
let title = args.count > 2 ? args[2] : "雨夜的灯塔"

let chapters: [(String, [String])] = [
    ("第一章 · 雨夜", [
        "那天夜里雨下得很大。港口的灯一盏接一盏地熄灭，只剩下远处灯塔还在转。",
        "林舟把外套裹紧，沿着码头往回走。他听见海浪拍打木桩的声音，一下，又一下，像是有人在敲门。",
        "他停下来，回头看了一眼。灯塔的光扫过海面，照亮了一条小船。船上没有人，桨却还在慢慢划动。",
        "这不可能。他对自己说。可是那条船越来越近，最后轻轻地靠在了他脚边的台阶上。",
    ]),
    ("第二章 · 守塔人", [
        "灯塔的守塔人姓陈，已经在岛上住了三十年。他说话很慢，每句话之间都要停一停，好像在听风。",
        "「那条船每年都会来一次。」老陈说，「它在等一个人。」",
        "林舟问他在等谁。老陈没有回答，只是把茶倒满，推到他面前。窗外的雨渐渐小了。",
        "第二天早上，林舟在灯塔的楼梯上发现了一本旧日记。纸已经发黄，第一页写着一个他很熟悉的名字。",
    ]),
    ("第三章 · 日记", [
        "日记是他祖父写的。林舟从来不知道祖父曾经来过这座岛。",
        "日记里说，那一年冬天，祖父在海上迷了路，是灯塔的光把他带回了岸边。从那以后，他每年都给守塔人写一封信。",
        "最后一页只有一句话：如果有一天我没能再来，请让那条船替我来。",
        "林舟合上日记，走到窗前。海面很平静，小船已经不见了。灯塔的光还在转，一圈，又一圈。",
    ]),
]

let pageRect = CGRect(x: 0, y: 0, width: 420, height: 595)
let textRect = pageRect.insetBy(dx: 40, dy: 50)
let body = NSFont(name: "PingFangSC-Regular", size: 15)!
let heading = NSFont(name: "PingFangSC-Semibold", size: 22)!
let para = NSMutableParagraphStyle()
para.lineSpacing = 7
para.paragraphSpacing = 12
para.firstLineHeadIndent = 30

let ctx = CGContext(out as CFURL, mediaBox: nil, [kCGPDFContextTitle: title, kCGPDFContextAuthor: "Tingvia 示例"] as CFDictionary)!
var chapterPages: [Int] = []
var page = 0
for (name, paragraphs) in chapters {
    let text = NSMutableAttributedString(string: name + "\n", attributes: [.font: heading, .paragraphStyle: { let p = NSMutableParagraphStyle(); p.paragraphSpacing = 20; return p }()])
    // 每段重复两次，让每章跨页
    for p in paragraphs + paragraphs { text.append(NSAttributedString(string: p + "\n", attributes: [.font: body, .paragraphStyle: para])) }
    let setter = CTFramesetterCreateWithAttributedString(text)
    var start = 0
    chapterPages.append(page)
    while start < text.length {
        var box = pageRect
        ctx.beginPage(mediaBox: &box)
        let frame = CTFramesetterCreateFrame(setter, CFRange(location: start, length: 0), CGPath(rect: textRect, transform: nil), nil)
        CTFrameDraw(frame, ctx)
        // 页脚页码
        let footer = CTLineCreateWithAttributedString(NSAttributedString(string: "\(page + 1)", attributes: [.font: NSFont.systemFont(ofSize: 10), .foregroundColor: NSColor.gray]))
        ctx.textPosition = CGPoint(x: pageRect.midX - 4, y: 24)
        CTLineDraw(footer, ctx)
        ctx.endPage()
        start += CTFrameGetVisibleStringRange(frame).length
        page += 1
    }
}

// 目录（大纲）。PDFDocument.write 会丢掉自己加的大纲，所以在生成时用 CoreGraphics 直接写
let outline: [String: Any] = ["Children": chapters.enumerated().map { i, c in
    ["Title": c.0, "Destination": chapterPages[i] + 1, "DestinationRect": CGRect(x: 0, y: pageRect.maxY, width: 0, height: 0).dictionaryRepresentation] as [String: Any]
}]
CGPDFContextSetOutline(ctx, outline as CFDictionary)
ctx.closePDF()
let doc = PDFDocument(url: out)!
print("\(out.path): \(doc.pageCount) 页，目录 \(doc.outlineRoot?.numberOfChildren ?? 0) 项")
