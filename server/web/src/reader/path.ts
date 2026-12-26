import type { WorkDetail } from "../types";
import { bookOf } from "../listenRead/structure";
import { isReadable } from "./DocView";

/** 打开阅读页时带的 history state。follow：回到正在听的那句（播放页点「看书」）；read：接着往下读到这一章，不算跳着看 */
export type ReadState = { follow?: number; read?: boolean } | null;

/** 这部作品的电子书能在网页里看吗 */
export const canRead = (w: WorkDetail) => {
  const book = bookOf(w);
  return book != null && (book.mediaType === "epub" || isReadable(book));
};
/** 看书；chapter：从目录里点开的那一章 */
export const readPath = (w: WorkDetail, chapter?: number | null) => `/works/${w.id}/read/${bookOf(w)!.id}${chapter != null ? `?chapter=${chapter}` : ""}`;
