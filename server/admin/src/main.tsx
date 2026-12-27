import { QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Redirect, Route, Router, Switch } from "wouter";
import { useHashLocation } from "wouter/use-hash-location";
import { api, ApiError, setUnauthorizedHandler } from "./api";
import { Layout } from "./Layout";
import { LoginPage } from "./pages/Login";
import { WorksPage } from "./pages/Works";
import { WorkPage } from "./pages/Work";
import { HomePage } from "./pages/Home";
import { LibrariesPage } from "./pages/Libraries";
import { AccessPage } from "./pages/Access";
import { SettingsPage } from "./pages/Settings";
import { AgentsPage } from "./pages/Agents";
import { ChangesPage } from "./pages/Changes";
import { ConvertPage } from "./pages/Convert";
import { TtsJobsPage } from "./pages/TtsJobs";
import { t, useLang } from "./i18n";
import { applyTheme, loadTheme } from "./theme";
import { FeedbackProvider, useToast } from "./ui/feedback";
import { LoadError } from "./ui/LoadError";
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
  // 会话没确认成（连不上、服务端出错）：不是没登录，别把人送去登录页
  const [error, setError] = useState<Error | null>(null);
  const [checking, setChecking] = useState(true);
  const toast = useToast();
  const check = async () => {
    setChecking(true);
    try {
      await api("/session");
      setAuthed(true);
      setError(null);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) setAuthed(false);
      else setError(err as Error);
    } finally {
      setChecking(false);
    }
  };
  useEffect(() => {
    setUnauthorizedHandler(() => {
      setAuthed(false);
      qc.clear();
    });
    void check();
  }, [qc]);

  if (authed === null) {
    if (!error) return null;
    return (
      <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-6">
        <LoadError error={error} onRetry={() => void check()} retrying={checking} />
      </main>
    );
  }
  if (!authed) return <LoginPage onLogin={() => setAuthed(true)} />;
  return (
    <Router hook={useHashLocation} aroundNav={aroundNav}>
      <Layout
        onLogout={async () => {
          try {
            await api("/logout", { method: "POST" });
          } catch (err) {
            // 401：会话早就失效了，和退出成功一样。其他：会话还在，不能装作已经退出
            if (!(err instanceof ApiError && err.status === 401)) {
              return toast.error(new Error(t("没能退出，这个浏览器还登录着，请重试：{error}", { error: (err as Error).message })));
            }
          }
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
          <Route path="/tts/new/:id?">{(p) => <ConvertPage key={p.id ?? ""} id={p.id ?? null} />}</Route>
          <Route path="/tts/:add?">{(p) => <TtsJobsPage add={p.add === "add"} />}</Route>
          <Route path="/agents" component={AgentsPage} />
          <Route path="/agents/changes/:id?">{(p) => <ChangesPage id={p.id ?? null} />}</Route>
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
