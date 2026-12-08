import { Button } from "../../../admin/src/ui/kit";
import { t } from "../i18n";

/** 数据没拉下来（连不上服务器、服务端出错）：说明原因，给一个重试。401 由 api.ts 统一回加入页，不会走到这里 */
export function LoadError({ error, onRetry, retrying }: { error: Error; onRetry: () => void; retrying?: boolean }) {
  return (
    <div role="alert" className="flex flex-col items-center gap-4 rounded-2xl border border-dashed border-line-strong px-6 py-10 text-center text-sm text-muted">
      <p className="max-w-md">{error.message || t("连不上服务器，请检查网络")}</p>
      <Button onClick={onRetry} disabled={retrying}>
        {t("重试")}
      </Button>
    </div>
  );
}
