// 表单提交的两个小工具：防连点、输入法组词时的回车不算提交
import { useRef, useState, type KeyboardEvent } from "react";

/**
 * 提交中：上一次还没完就不再执行，返回 [提交中, 执行]。
 * 用 ref 拦（状态要等重新渲染才变，连点两下很快时两次都会读到旧值），按钮用 busy 变灰
 */
export function useSubmit(): [boolean, <T>(fn: () => Promise<T>) => Promise<T | undefined>] {
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const run = async <T,>(fn: () => Promise<T>) => {
    if (running.current) return undefined;
    running.current = true;
    setBusy(true);
    try {
      return await fn();
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  return [busy, run];
}

/** 输入法正在组词：这时的回车是选字，不是提交。Safari 选完字的那次回车 isComposing 已经是 false，keyCode 仍是 229 */
export const isComposing = (e: KeyboardEvent) => e.nativeEvent.isComposing || e.keyCode === 229;
