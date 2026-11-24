// 打包时 Bun 把 import 的素材输出到 admin/dist，值是它的网址（/admin/name-hash.webp）
declare module "*.webp" {
  const url: string;
  export default url;
}
