import { QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Redirect, Route, Router, Switch } from "wouter";
import { useHashLocation } from "wouter/use-hash-location";
import { api, setUnauthorizedHandler } from "./api";
import { Layout } from "./Layout";
import { LoginPage } from "./pages/Login";
import { WorksPage } from "./pages/Works";
import { WorkPage } from "./pages/Work";
import { HomePage } from "./pages/Home";
import { LibrariesPage } from "./pages/Libraries";
import { AccessPage } from "./pages/Access";
import { SettingsPage } from "./pages/Settings";
import { useLang } from "./i18n";
import { applyTheme, loadTheme } from "./theme";
import { FeedbackProvider } from "./ui/feedback";
import { bookShared, routeMotion } from "./ui/motion";
import { keys } from "./queries";
import type { WorkDetail } from "./types";

applyTheme(loadTheme());

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: true, staleTime: 5_000 } },
});

// 换页动画：进作品详情前先等详情数据（最多 450ms），书封才能飞到位
const aroundNav = routeMotion({
  current: () => location.hash.replace(/^#/, "") || "/",
  prepare: (to) => {
    const id = /^\/works\/([^/?#]+)$/.exec(to)?.[1];
    return id ? queryClient.ensureQueryData({ queryKey: keys.work(id), queryFn: () => api<WorkDetail>(`/works/${id}`) }) : undefined;
  },
  shared: bookShared,
});

function App() {
  const qc = useQueryClient();
  // null = 还在确认会话
  const [authed, setAuthed] = useState<boolean | null>(null);
  useEffect(() => {
    setUnauthorizedHandler(() => {
      setAuthed(false);
      qc.clear();
    });
    api("/session").then(
      () => setAuthed(true),
      () => setAuthed(false),
    );
  }, [qc]);

  if (authed === null) return null;
  if (!authed) return <LoginPage onLogin={() => setAuthed(true)} />;
  return (
    <Router hook={useHashLocation} aroundNav={aroundNav}>
      <Layout
        onLogout={async () => {
          await api("/logout", { method: "POST" }).catch(() => {});
          qc.clear();
          setAuthed(false);
        }}
      >
        <Switch>
          <Route path="/works" component={WorksPage} />
          <Route path="/works/:id">{(p) => <WorkPage key={p.id} id={p.id} />}</Route>
          <Route path="/home/:tab?">{(p) => <HomePage tab={p.tab === "notices" ? "notices" : "featured"} />}</Route>
          <Route path="/libraries" component={LibrariesPage} />
          <Route path="/access" component={AccessPage} />
          <Route path="/settings" component={SettingsPage} />
          {/* 旧地址 */}
          <Route path="/featured"><Redirect to="/home" replace /></Route>
          <Route path="/notices"><Redirect to="/home/notices" replace /></Route>
          <Route><Redirect to="/works" replace /></Route>
        </Switch>
      </Layout>
    </Router>
  );
}

/** 订阅语言：切换后整棵树用新语言重新渲染（不刷新、不丢页面状态） */
function Root() {
  const lang = useLang();
  // 服务端生成的文字（扫描状态等）也按请求语言返回：切换后重新拉一遍
  const first = useRef(true);
  useEffect(() => {
    if (first.current) first.current = false;
    else queryClient.invalidateQueries();
  }, [lang]);
  return (
    <QueryClientProvider client={queryClient}>
      <FeedbackProvider>
        <App />
      </FeedbackProvider>
    </QueryClientProvider>
  );
}

createRoot(document.getElementById("root")!).render(<Root />);
