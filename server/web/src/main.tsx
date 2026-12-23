// 网页收听：服务端自带的轻量播放端。和后台共用主题、组件和 i18n 工具，不共用登录状态
import { QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { Redirect, Route, Router, Switch, useRoute } from "wouter";
import { bookShared, routeMotion } from "../../admin/src/ui/motion";
import { api, ApiError, setUnauthorizedHandler } from "./api";
import { close as closePlayer } from "./player/store";
import { LoadError } from "./ui/LoadError";
import type { WorkDetail } from "./types";
import { useLang } from "./i18n";
import { Layout } from "./Layout";
import { keys, useMe, useServerInfo } from "./queries";
import { HomePage } from "./pages/Home";
import { JoinPage } from "./pages/Join";
import { InvitePage } from "./pages/Invite";
import { WorkPage } from "./pages/Work";
import { WorksPage } from "./pages/Works";
import { ReadPage } from "./pages/Read";

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: true, staleTime: 5_000 } },
});

/** 换页动画。进作品详情前先等详情数据（卡片上悬停时已经预取，通常是现成的），书封才能直接飞到位 */
const aroundNav = routeMotion({
  current: () => location.pathname,
  prepare: (to) => {
    const id = /^\/works\/([^/?#]+)$/.exec(to)?.[1];
    return id ? queryClient.ensureQueryData({ queryKey: keys.work(decodeURIComponent(id)), queryFn: () => api<WorkDetail>(`/works/${id}`) }) : undefined;
  },
  shared: bookShared,
});

function App() {
  const qc = useQueryClient();
  const info = useServerInfo();
  const me = useMe();
  const [invite] = useRoute("/invite");
  useEffect(() => {
    // 设备被撤销、退出：停掉正在放的（流地址已经没有权限了），清掉缓存的数据，回到加入页
    setUnauthorizedHandler(() => {
      closePlayer();
      // me 不能先删再设：删掉后 useMe 还订着旧的那份，收不到变化，页面会停在原地
      qc.setQueryData(keys.me, null);
      qc.removeQueries({ predicate: (q) => q.queryKey[0] !== keys.info[0] && q.queryKey[0] !== keys.me[0] });
    });
  }, [qc]);

  // 邀请页不管加没加入都能看（已加入的浏览器、公开模式也要能「在 App 中打开」）
  if (invite) return <InvitePage />;
  if (me.isPending) return null;
  // 连不上服务器、服务端出错：不是没加入，别把人送去加入页
  // 已经登录、只是重新拉取失败（比如切换语言时服务器连不上）时 me.data 还在：别把整个应用连同播放器换成错误页
  if (me.isError && !me.data && !(me.error instanceof ApiError && me.error.status === 401)) {
    return (
      <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center px-6">
        <LoadError error={me.error} onRetry={() => void me.refetch()} retrying={me.isFetching} />
      </main>
    );
  }
  // /auth/me 401（还没加入或令牌失效）→ 加入页。public 模式不需要加入，me 成功但 device 为 null
  if (!me.data) {
    return (
      <Switch>
        <Route path="/join" component={JoinPage} />
        <Route>
          <Redirect to={`/join${location.search}`} replace />
        </Route>
      </Switch>
    );
  }
  return (
    <Layout serverName={info.data?.name} device={me.data.device}>
      <Switch>
        <Route path="/" component={HomePage} />
        <Route path="/works" component={WorksPage} />
        <Route path="/works/:id">{(p) => <WorkPage key={p.id} id={p.id} />}</Route>
        <Route path="/works/:id/read/:asset">{(p) => <ReadPage key={p.asset} workId={p.id} assetId={p.asset} />}</Route>
        <Route>
          <Redirect to="/" replace />
        </Route>
      </Switch>
    </Layout>
  );
}

/** 订阅语言：切换后整棵树用新语言重新渲染（不刷新、不丢页面状态） */
function Root() {
  const lang = useLang();
  // 服务端的报错文字也按请求语言返回：切换后重新拉一遍
  const first = useRef(true);
  useEffect(() => {
    if (first.current) first.current = false;
    else queryClient.invalidateQueries();
  }, [lang]);
  return (
    <QueryClientProvider client={queryClient}>
      <Router aroundNav={aroundNav}>
        <App />
      </Router>
    </QueryClientProvider>
  );
}

createRoot(document.getElementById("root")!).render(<Root />);

// PWA：只在安全上下文（HTTPS 或 localhost）里能注册；局域网 http 打开时浏览器不允许，跳过
if ("serviceWorker" in navigator && window.isSecureContext) {
  window.addEventListener("load", () => void navigator.serviceWorker.register("/sw.js").catch(() => {}));
}
