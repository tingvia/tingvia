import { useState } from "react";
import { api } from "../api";
import { Seal } from "../ui/Cover";
import { Button, Input } from "../ui/kit";

export function LoginPage({ onLogin }: { onLogin: () => void }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <div className="grid min-h-screen place-items-center bg-bg px-4 py-12">
      <div className="flex w-full max-w-[380px] flex-col items-center gap-8">
        <div className="flex flex-col items-center gap-4">
          <Seal className="size-16 rounded-2xl text-[34px] shadow-[0_12px_40px_-12px_rgb(184_67_47/0.6)]" />
          <div className="flex flex-col items-center gap-0.5">
            <h1 className="font-serif text-3xl font-bold tracking-wide">Tingvia</h1>
            <p className="text-sm text-muted">管理后台</p>
          </div>
        </div>
        <form
          className="flex w-full flex-col gap-4 rounded-[20px] border border-line bg-surface p-7"
          onSubmit={async (e) => {
            e.preventDefault();
            const form = e.currentTarget;
            setError("");
            setBusy(true);
            try {
              await api("/login", { method: "POST", body: { password: (form.elements.namedItem("password") as HTMLInputElement).value } });
              onLogin();
            } catch (err) {
              setError((err as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          <label className="flex flex-col gap-2 text-[13px] text-muted">
            管理员密码
            <Input name="password" type="password" autoComplete="current-password" required autoFocus className="h-12 text-base" />
          </label>
          {error && (
            <p role="alert" className="text-[13px] text-danger">
              {error}
            </p>
          )}
          <Button type="submit" variant="primary" className="h-12 text-base" disabled={busy}>
            登录
          </Button>
          <p className="text-center text-xs leading-relaxed text-muted">
            第一次登录？密码是环境变量 <code className="font-mono text-ink-2">TINGVIA_ADMIN_PASSWORD</code>，没设的话在服务器第一次启动的日志里
          </p>
        </form>
      </div>
    </div>
  );
}
