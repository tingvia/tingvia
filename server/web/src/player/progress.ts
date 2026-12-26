/**
 * 本地进度：按作品一条，记当前集、资源和秒数（听），另一张表按电子书一条，记看到哪句（看）。
 * 和 App 不互通（App 的进度走 iCloud），页脚有说明。两张表各存各的，听和看谁新谁算数在 listenRead/convert.ts 里换算
 */
import type { Reading } from "../listenRead/convert";
import { localRecords } from "./localRecords";
import type { Progress } from "./progressRule";

export type { Progress };

const listened = localRecords<Progress>({ dbName: "tingvia-web", store: "progress", key: "workId", channelName: "tingvia-web-progress" });
export const progressReady = listened.ready;
export const getProgress = listened.get;
export const saveProgress = listened.save;
/** 全部进度，最近听的在前 */
export const listProgress = listened.list;
/** 某部作品的进度，变化时重新渲染 */
export const useProgress = listened.use;
/** 全部进度，最近听的在前（继续收听） */
export const useProgressList = listened.useList;
export const onRemoteProgress = listened.onRemote;

// 单独一个数据库：给老的那个升版本的话，还开着旧页面的标签页会挡住升级，新页面的进度就存不下来
const read = localRecords<Reading>({ dbName: "tingvia-web-reading", store: "reading", key: "documentId", channelName: "tingvia-web-reading" });
export const readingReady = read.ready;
export const getReading = read.get;
export const saveReading = read.save;
/** 某本电子书看到哪，变化时重新渲染 */
export const useReading = read.use;
