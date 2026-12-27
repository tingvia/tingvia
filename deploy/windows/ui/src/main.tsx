import { createRoot } from "react-dom/client";
import { App } from "./App";

// 像本地程序：不出浏览器的右键菜单（输入框里保留，粘贴要用），不让拖图片，F5 / Ctrl+R 不刷新
document.addEventListener("contextmenu", (e) => {
  if (!(e.target instanceof HTMLInputElement)) e.preventDefault();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "F5" || (e.ctrlKey && e.key.toLowerCase() === "r")) e.preventDefault();
});

createRoot(document.getElementById("root")!).render(<App />);
