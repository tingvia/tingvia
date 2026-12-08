/** 英文词条：一句话，或按数量分单复数的两句（服务端的词条检查测试也用它，所以单独放、不依赖浏览器环境） */
export type Entry = string | { one: string; other: string };
