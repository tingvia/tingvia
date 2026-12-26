// 交互控件：更多操作菜单、开关、拖动排序列表、拖放上传区
import { DndContext, KeyboardSensor, PointerSensor, useSensor, useSensors, type CollisionDetection, type DragEndEvent } from "@dnd-kit/core";
import { arrayMove, SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { DropdownMenu, Switch as RSwitch } from "radix-ui";
import { useRef, useState, type ReactNode } from "react";
import { t } from "../i18n";
import { IconDots, IconGrip, IconUpload } from "./icons";
import { cx, IconButton } from "./kit";

export type MenuItem = { label: string; onSelect: () => void; danger?: boolean; disabled?: boolean };

/** 「…」更多操作 */
export function Menu({ label, items }: { label?: string; items: (MenuItem | null | false)[] }) {
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild>
        <IconButton label={label ?? t("更多操作")}>
          <IconDots />
        </IconButton>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={4} className="z-50 min-w-36 rounded-xl border border-line bg-surface p-1 shadow-pop">
          {items.filter((x): x is MenuItem => !!x).map((it) => (
            <DropdownMenu.Item
              key={it.label}
              disabled={it.disabled}
              onSelect={it.onSelect}
              className={cx(
                "flex h-9 cursor-pointer items-center rounded-lg px-3 text-sm outline-none select-none data-disabled:cursor-default data-disabled:opacity-40 data-highlighted:bg-sunken",
                it.danger ? "text-danger" : "text-ink",
              )}
            >
              {it.label}
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

export function Switch({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <RSwitch.Root
      checked={checked}
      onCheckedChange={onChange}
      aria-label={label}
      className="relative h-8 w-[52px] shrink-0 rounded-full bg-line-strong transition data-[state=checked]:bg-amber"
    >
      <RSwitch.Thumb className="block size-[26px] translate-x-[3px] rounded-full bg-white shadow transition data-[state=checked]:translate-x-[23px]" />
    </RSwitch.Root>
  );
}

/** 落到上沿离得最近的那一行。按中心算的话，展开了的一行很高，用键盘往上移一格还是离自己原来的位置近，移不动 */
const closestTop: CollisionDetection = ({ collisionRect, droppableContainers, droppableRects }) =>
  droppableContainers
    .flatMap((container) => {
      const rect = droppableRects.get(container.id);
      return rect ? [{ id: container.id, data: { droppableContainer: container, value: Math.abs(rect.top - collisionRect.top) } }] : [];
    })
    .sort((a, b) => a.data.value - b.data.value);

/**
 * 可拖动排序的列表。每行通过 renderItem 的 handle 参数拿到拖动把手（也能用键盘：聚焦把手按空格，方向键移动）。
 * 拖完调用 onReorder(新顺序)。
 */
export function SortableList<T extends { id: string }>({
  items,
  onReorder,
  renderItem,
  className,
  itemClassName,
}: {
  items: T[];
  onReorder: (next: T[]) => void;
  renderItem: (item: T, index: number, handle: ReactNode) => ReactNode;
  className?: string;
  itemClassName?: string;
}) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const from = items.findIndex((x) => x.id === active.id);
    const to = items.findIndex((x) => x.id === over.id);
    onReorder(arrayMove(items, from, to));
  };
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestTop}
      onDragEnd={onDragEnd}
      accessibility={{
        screenReaderInstructions: { draggable: t("按空格键拿起，用上下方向键移动，再按空格键放下；按 Esc 取消。") },
        announcements: {
          onDragStart: () => t("已拿起"),
          onDragOver: () => "",
          onDragEnd: ({ over }) => (over ? t("已放下") : t("已取消")),
          onDragCancel: () => t("已取消"),
        },
      }}
    >
      <SortableContext items={items.map((x) => x.id)} strategy={verticalListSortingStrategy}>
        <ol className={className}>
          {items.map((item, i) => (
            <SortableRow key={item.id} id={item.id} className={itemClassName}>
              {(handle) => renderItem(item, i, handle)}
            </SortableRow>
          ))}
        </ol>
      </SortableContext>
    </DndContext>
  );
}

function SortableRow({ id, className, children }: { id: string; className?: string; children: (handle: ReactNode) => ReactNode }) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id });
  const handle = (
    <button
      type="button"
      ref={setActivatorNodeRef}
      {...attributes}
      {...listeners}
      aria-label={t("拖动排序")}
      className="grid h-11 w-7 shrink-0 cursor-grab touch-none place-items-center rounded-md text-faint hover:text-muted active:cursor-grabbing"
    >
      <IconGrip />
    </button>
  );
  return (
    <li
      ref={setNodeRef}
      data-sortable-id={id}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cx(className, isDragging && "relative z-10 bg-surface shadow-pop")}
    >
      {children(handle)}
    </li>
  );
}

/** 拖入文件或点击选择 */
export function DropZone({ onFiles, children, multiple = true, accept, className, testId }: { onFiles: (files: File[]) => void; children: ReactNode; multiple?: boolean; accept?: string; className?: string; testId?: string }) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => input.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          if (e.dataTransfer.files.length) onFiles([...e.dataTransfer.files]);
        }}
        className={cx(
          "flex min-h-[52px] w-full items-center justify-center gap-2 rounded-xl border-[1.5px] border-dashed px-4 py-3 text-sm transition",
          over ? "border-amber bg-amber-wash text-amber-text" : "border-line-strong text-muted hover:border-faint hover:text-ink",
          className,
        )}
      >
        <IconUpload size={16} />
        {children}
      </button>
      <input
        ref={input}
        type="file"
        hidden
        multiple={multiple}
        accept={accept}
        data-testid={testId}
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = "";
          if (files.length) onFiles(files);
        }}
      />
    </>
  );
}
