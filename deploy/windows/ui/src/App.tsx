// 一整张画（和后台登录页同一张）上叠一张描金卡片，卡片的内容随状态换。画里的灯亮着 = 服务在运行
import { useEffect, useState } from "react";
import { Art } from "../../../../server/admin/src/ui/Art";
import { Button } from "../../../../server/admin/src/ui/kit";
import { call, onState, type State } from "./bridge";
import { Home } from "./Home";
import { setLang, t } from "./i18n";
import { Face } from "./parts";
import { Setup } from "./Setup";
import { TitleBar } from "./TitleBar";

export function App() {
  const [state, setState] = useState<State | null>(null);
  useEffect(() => {
    // 先订阅再取，中间变了也不会漏
    const off = onState(setState);
    void off.then(() => call<State>("get_state")).then(setState);
    return () => void off.then((f) => f());
  }, []);
  const loaded = state !== null;
  useEffect(() => {
    if (!loaded) return;
    // 图和标题字体都好了再让窗口出现
    const art = [...document.images].map((i) => i.decode().catch(() => {}));
    void Promise.all([document.fonts.ready, ...art]).then(() => call("ready"));
  }, [loaded]);
  if (!state) return null;
  setLang(state.lang);

  const lit = Boolean(state.setup) || state.status.kind === "running";
  return (
    <div className="relative h-full overflow-hidden">
      <div aria-hidden className="lamp pointer-events-none absolute inset-0" data-lit={lit}>
        <Art name="login" className="login-art size-full object-cover object-left" />
      </div>
      <main className="absolute inset-y-0 right-9 grid w-[364px] place-items-center pt-6">
        <section className="gilt-frame relative w-full rounded-[3px] bg-surface px-8 pt-7 pb-6 shadow-pop">
          {/* 四角压线单独一层：.gilt-corners 会占用 background，和卡片底色不能写在一起 */}
          <span aria-hidden className="gilt-corners pointer-events-none absolute inset-0" />
          {state.closing ? (
            <Face key="closing" title={t("服务还在运行")} note={t("关掉窗口不影响收听。它在任务栏右下角的图标里，有时收在「^」后面；要停下来，右键图标选「停止服务并退出」。")}>
              <Button variant="primary" className="h-11 text-base" autoFocus onClick={() => call("acknowledge_close")}>
                {t("知道了")}
              </Button>
            </Face>
          ) : state.setup ? (
            <Setup {...state.setup} />
          ) : (
            <Home state={state} />
          )}
        </section>
      </main>
      <TitleBar />
    </div>
  );
}
