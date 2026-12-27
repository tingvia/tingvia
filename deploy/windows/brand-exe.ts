// 给随包的服务端 exe 换上我们的图标、名称和版本信息。Bun 只有在 Windows 上编译时才能设，交叉编译出来的写着「Bun」：
// 任务管理器、Windows 的网络访问提示里都会这么显示，看不出是什么程序。
//   bun brand-exe.ts <exe> <图标 .ico> <版本号>      原地修改
//
// 只换 .rsrc 段里的内容，段的位置和大小都不动：Bun 把代码放在它后面的 .bun 段里，后面的段一挪，Windows 就不认这个 exe 了。
import { join } from "node:path";

const { NtExecutable, NtExecutableResource, Data, Resource } = (await import(
  join(import.meta.dir, "../../server/node_modules/resedit/dist/index.js")
)) as typeof import("../../server/node_modules/resedit");

const [path, ico, version] = process.argv.slice(2) as [string, string, string];
const file = Buffer.from(await Bun.file(path).arrayBuffer());

/** PE 头里用得到的几个位置 */
function layout(b: Buffer) {
  const pe = b.readUInt32LE(0x3c);
  if (b.toString("latin1", pe, pe + 4) !== "PE\0\0" || b.readUInt16LE(pe + 24) !== 0x20b) throw new Error("不是 64 位的 exe");
  const count = b.readUInt16LE(pe + 6);
  const table = pe + 24 + b.readUInt16LE(pe + 20);
  const sections = Array.from({ length: count }, (_, i) => {
    const o = table + i * 40;
    return { name: b.toString("latin1", o, o + 8).replace(/\0+$/, ""), virtualSize: b.readUInt32LE(o + 8), address: b.readUInt32LE(o + 12), rawSize: b.readUInt32LE(o + 16), raw: b.readUInt32LE(o + 20) };
  });
  const rsrc = sections.find((s) => s.name === ".rsrc");
  if (!rsrc) throw new Error("没有 .rsrc 段");
  // 数据目录第 3 项（下标 2）是资源
  return { countAt: pe + 6, resourceDir: pe + 24 + 112 + 2 * 8, sections, rsrc };
}

const old = layout(file);
// resedit 不收资源段后面还有别的段的 exe：给它一份「没有 .bun 段」的副本，只取它生成的资源段
const copy = Buffer.from(file);
if (old.sections.at(-1)!.name !== ".bun") throw new Error("最后一段不是 .bun，Bun 的打包格式变了");
copy.writeUInt16LE(old.sections.length - 1, old.countAt);
const exe = NtExecutable.from(copy.buffer.slice(copy.byteOffset, copy.byteOffset + copy.length) as ArrayBuffer, { ignoreCert: true });
const res = NtExecutableResource.from(exe);

const icons = Data.IconFile.from(await Bun.file(ico).arrayBuffer()).icons.map((i) => i.data);
const groups = Resource.IconGroupEntry.fromEntries(res.entries);
for (const g of groups.length ? groups : [{ id: 1, lang: 1033 }]) Resource.IconGroupEntry.replaceIconsForResource(res.entries, g.id, g.lang, icons);

const info = Resource.VersionInfo.fromEntries(res.entries)[0] ?? Resource.VersionInfo.createEmpty();
const [major = 0, minor = 0, patch = 0] = version.split(/[.-]/).map(Number);
info.setFileVersion(major, minor, patch, 0, 1033);
info.setProductVersion(major, minor, patch, 0, 1033);
info.setStringValues(
  { lang: 1033, codepage: 1200 },
  { FileDescription: "Tingvia Server", ProductName: "Tingvia Server", CompanyName: "Tingvia", OriginalFilename: "tingvia-server.exe", InternalName: "tingvia-server", LegalCopyright: "AGPL-3.0", FileVersion: version, ProductVersion: version },
);
// 原来的 Bun 版本信息可能是别的语言编码，留着会抢先显示
for (const l of info.getAllLanguagesForStringValues()) if (l.lang !== 1033 || l.codepage !== 1200) info.removeAllStringValues(l);
info.outputToResourceEntries(res.entries);
res.outputResource(exe);

const made = Buffer.from(exe.generate());
const { rsrc } = layout(made);
const size = made.readUInt32LE(layout(made).resourceDir + 4);
// 资源里的地址是相对整个映像的，段的起始地址必须一样；也要放得下
if (rsrc.address !== old.rsrc.address || size > Math.min(old.rsrc.virtualSize, old.rsrc.rawSize)) throw new Error("新资源放不进原来的 .rsrc 段");
file.fill(0, old.rsrc.raw, old.rsrc.raw + old.rsrc.rawSize);
made.copy(file, old.rsrc.raw, rsrc.raw, rsrc.raw + size);
file.writeUInt32LE(size, old.resourceDir + 4);
await Bun.write(path, file);
