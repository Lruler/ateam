import { ChatsIcon, CloseIcon, DocumentIcon, type IconComponent } from "@/icons";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { restrictToHorizontalAxis } from "@dnd-kit/modifiers";
import {
  SortableContext,
  horizontalListSortingStrategy,
  sortableKeyboardCoordinates,
  useSortable,
} from "@dnd-kit/sortable";
import { cn } from "@/lib/cn";
import { animateLayoutChanges } from "@/components/layout/list-drag-sort";
import { AppContextMenu, AppContextMenuItem } from "@/components/menus/app-context-menu";
import {
  isRemovable,
  tabKey,
  type Tab,
} from "@/features/conversation-shell/model/conversation-tabs";
import { t } from "@/lib/i18n";

export interface ConversationTabBarProps {
  tabs: Tab[];
  activeKey: string;
  onActivate: (key: string) => void;
  onReorder: (fromIndex: number, toIndex: number) => void;
  onClose: (key: string) => void;
}

export interface TabPresentation {
  icon: IconComponent;
  label: string;
}

export function tabPresentation(tab: Tab): TabPresentation {
  return tab.kind === "attachment"
    ? { icon: DocumentIcon, label: tab.filename }
    : { icon: ChatsIcon, label: t("conversationShell.chat") };
}

export function ConversationTabBar({
  tabs,
  activeKey,
  onActivate,
  onReorder,
  onClose,
}: ConversationTabBarProps): JSX.Element {
  const ids = tabs.map(tabKey);
  const sensors = useSensors(
    // 4px activation so a plain click still activates the tab rather than
    // starting a drag (same threshold as the sidebar sort).
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  return (
    <div
      data-conversation-tabs
      role="tablist"
      className="flex h-(--conversation-tab-strip-height) shrink-0 items-stretch gap-1 overflow-x-auto border-b border-border-subtle px-2 scrollbar-hide"
    >
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        modifiers={[restrictToHorizontalAxis]}
        onDragEnd={({ active, over }) => {
          if (!over || active.id === over.id) return;
          const from = ids.indexOf(String(active.id));
          const to = ids.indexOf(String(over.id));
          if (from < 0 || to < 0) return;
          onReorder(from, to);
        }}
      >
        <SortableContext items={ids} strategy={horizontalListSortingStrategy}>
          {tabs.map((tab) => {
            const key = tabKey(tab);
            return (
              <SortableTab
                key={key}
                id={key}
                presentation={tabPresentation(tab)}
                active={key === activeKey}
                onActivate={() => onActivate(key)}
                onClose={isRemovable(tab) ? () => onClose(key) : undefined}
              />
            );
          })}
        </SortableContext>
      </DndContext>
    </div>
  );
}

function SortableTab({
  id,
  presentation,
  active,
  onActivate,
  onClose,
}: {
  id: string;
  presentation: TabPresentation;
  active: boolean;
  onActivate: () => void;
  onClose?: () => void;
}): JSX.Element {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id,
    animateLayoutChanges,
  });
  const { icon: Icon, label } = presentation;
  // The sortable node is the OUTER wrapper: it owns the ref, drag transform and
  // the active underline. The activation region and the close button are its
  // siblings, so the close control is never a nested interactive inside the
  // tab's own button. A 2px bottom border on both states (transparent when
  // inactive) keeps the label baseline from shifting on activation. 稳定 > 自适应.
  // The underline is ink (not accent): a view tab is a utility navigator, so it
  // stays in the neutral ink vocabulary and matches its own label ink.
  const chip = (
    <div
      ref={setNodeRef}
      style={{
        transform: transform ? `translate3d(${transform.x}px, 0, 0)` : undefined,
        transition,
        opacity: isDragging ? 0.6 : undefined,
        zIndex: isDragging ? 1 : undefined,
        position: isDragging ? "relative" : undefined,
      }}
      data-conversation-tab
      data-active={active || undefined}
      className={cn(
        "flex shrink-0 items-center border-b-2 transition-colors",
        active ? "border-text-primary" : "border-transparent",
      )}
    >
      <button
        type="button"
        onClick={onActivate}
        {...attributes}
        {...listeners}
        // Tab semantics win over dnd-kit's default `role="button"` (spread above).
        role="tab"
        aria-selected={active}
        className={cn(
          "flex shrink-0 cursor-pointer select-none items-center gap-1.5 whitespace-nowrap pl-2.5 text-xs font-semibold transition-colors",
          onClose ? "pr-1" : "pr-2.5",
          active ? "text-text-primary" : "text-text-muted hover:text-text-primary",
        )}
      >
        <Icon className="size-3.5 shrink-0" aria-hidden />
        {label}
      </button>
      {onClose ? (
        <button
          type="button"
          aria-label={t("conversationShell.closeTab", { name: label })}
          title={t("common.close")}
          // Sibling of the activation button, so its click never activates the
          // tab; stopPropagation guards against any future ancestor handler and
          // the right-click menu that wraps the whole chip.
          onClick={(event) => {
            event.stopPropagation();
            onClose();
          }}
          className="mr-1.5 flex shrink-0 cursor-pointer items-center p-0.5 text-text-muted transition-colors hover:text-text-primary"
        >
          <CloseIcon className="size-3" aria-hidden />
        </button>
      ) : null}
    </div>
  );

  if (!onClose) return chip;
  return (
    <AppContextMenu trigger={chip} contentClassName="min-w-0">
      <AppContextMenuItem icon={<CloseIcon className="size-3.5" />} onSelect={onClose}>
        {t("conversationShell.remove")}
      </AppContextMenuItem>
    </AppContextMenu>
  );
}
