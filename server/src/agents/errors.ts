import type { Msg } from "../i18n";

/**
 * 工具出的错：message 给模型看（英文），要说清楚怎么改正；里面不能有绝对路径。
 * 后台也会走到的检查（配对）另带一句给人看的 shown，和接口用的状态码
 */
export class ToolError extends Error {
  constructor(
    message: string,
    readonly shown?: Msg,
    readonly status: 404 | 409 = 409,
  ) {
    super(message);
  }
}
