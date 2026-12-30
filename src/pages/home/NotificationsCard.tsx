import { useLayoutEffect, useRef } from "react";
import { NOTIFICATION_PAGE_SIZE, type NotificationRow } from "../../core/index.ts";
import {
  showsFailure,
  useNotificationMarks,
  type DashboardRead,
  type NotificationAnswer,
  type NotificationList,
} from "../../data/index.ts";
import { paths } from "../../routing/index.ts";
import {
  CardRow,
  CardRowLink,
  CompactPagination,
  fullDate,
  relativeTime,
  Skeleton,
  StatusBadge,
  StrokeIcon,
  Tag,
  TextButton,
} from "../../ui/index.ts";
import { RouterLink } from "../../widgets/index.ts";
import { FailedRow, HomeCard } from "./HomeCard.tsx";
import type { NotificationsView } from "./notificationsView.ts";
import { emptyWords, FILTERS, rowWords } from "./notificationWords.ts";

/** The newest rows a closed list shows. */
const CLOSED_LENGTH = 5;

const ICONS = { draw: "ballot", appeal: "gavel", payout: "scales" } as const;

function DrawMark({ row }: { readonly row: NotificationRow }) {
  if (row.kind !== "draw") return null;
  if (row.unchecked) return <StatusBadge tone="neutral">Could not be checked</StatusBadge>;
  return row.voting === "missed" ? <StatusBadge tone="warning">Vote missed</StatusBadge> : null;
}

interface NotificationsCardProps {
  /** The rows of `view`; undefined while the page shows no account: the card is its head alone. */
  readonly read: DashboardRead<NotificationAnswer> | undefined;
  readonly view: NotificationsView;
  readonly onView: (view: NotificationsView) => void;
}

/** The juror's unread notifications: the newest few, or all of them in pages. A row opens its case and is read then. */
export function NotificationsCard({ read, view, onView }: NotificationsCardProps) {
  const { filter, open, page } = view;
  const marks = useNotificationMarks();
  const card = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLHeadingElement>(null);

  const rows = read?.data?.rows ?? [];
  const list = read?.data?.status === "ok" ? read.data : undefined;
  const count = list && `${list.unread}${list.unreadExact ? "" : "+"}`;
  const pages = Math.ceil((list?.unread ?? rows.length) / NOTIFICATION_PAGE_SIZE);
  // Not past the last page there are rows of: a list can get shorter, and a page can still load or fail to.
  const shown = Math.max(1, Math.min(page, Math.ceil(rows.length / NOTIFICATION_PAGE_SIZE)));
  const start = open ? (shown - 1) * NOTIFICATION_PAGE_SIZE : 0;
  const visible = rows.slice(start, start + (open ? NOTIFICATION_PAGE_SIZE : CLOSED_LENGTH));

  // The mark covers every kind and page, and the appeals this list may miss, which the juror would never see. So it is
  // offered only on a whole list of every kind, open or short enough to be seen at once.
  const canMarkAll =
    list !== undefined &&
    rows.length > 0 &&
    read?.isError === false &&
    filter === "all" &&
    list.appealsComplete &&
    (open || (rows.length <= CLOSED_LENGTH && !list.more));
  const markAll = (all: NotificationList) => {
    const kept = marks.markAllRead(all);
    onView({ ...view, refused: !kept });
    // The button leaves with the rows.
    if (kept) title.current?.focus({ preventScroll: true });
  };

  const hasToggle = open || rows.length > CLOSED_LENGTH || list?.more === true;

  // A press at the foot of a long list would leave the reader below or amid the rows it brings. So when the card's top
  // was above the screen it comes back, once those rows are there or their load has ended.
  const awaited = useRef<{
    readonly view: NotificationsView;
    readonly above: boolean;
    readonly focus: Element | null;
  }>();
  const isAbove = () => (card.current?.getBoundingClientRect().top ?? 0) < 0;
  const turn = (next: NotificationsView) => {
    awaited.current = { view: next, above: isAbove(), focus: document.activeElement };
    onView(next);
  };
  useLayoutEffect(() => {
    const asked = awaited.current;
    if (asked?.view !== view) return;
    const isThere = shown === page && (!open || visible.length > 0);
    if (!isThere && read?.retrying === true) return;
    awaited.current = undefined;
    // The reader went on to something else while the rows were loading. The body has focus when the pressed button left.
    if (document.activeElement !== asked.focus && document.activeElement !== document.body) return;
    // The pressed button left with the rows.
    if (!hasToggle) title.current?.focus({ preventScroll: true });
    if (!asked.above) return;
    // Fewer rows than before can have brought the top back already.
    if (isAbove()) card.current?.scrollIntoView();
    // "Show fewer" keeps the focus: it is "Show all" now.
    if (open) card.current?.querySelector("a")?.focus({ preventScroll: true });
  });

  return (
    <div ref={card}>
      <HomeCard
        tab="bell"
        title="Notifications"
        titleRef={title}
        count={
          rows.length > 0 && count !== undefined ? (
            <>
              {count}
              <span className="sr-only"> {filter === "to-vote" ? "still to vote on" : "unread"}</span>
            </>
          ) : undefined
        }
        end={
          canMarkAll ? (
            <TextButton
              onPress={() => {
                markAll(list);
              }}
            >
              Mark all as read
            </TextButton>
          ) : undefined
        }
      >
        {read !== undefined && (
          <CardRow>
            <div role="group" aria-label="Filter notifications" className="flex flex-wrap gap-2">
              {FILTERS.map(([value, word]) => (
                <Tag
                  key={value}
                  text={word}
                  toggle
                  active={value === filter}
                  onPress={() => {
                    onView({ filter: value, open, page: 1 });
                  }}
                />
              ))}
            </div>
          </CardRow>
        )}
        {read?.isPending === true &&
          Array.from({ length: CLOSED_LENGTH }, (_, index) => (
            <CardRow key={index}>
              <Skeleton className="h-5 w-2/3" />
            </CardRow>
          ))}
        {read !== undefined && (showsFailure(read) || read.data?.status === "error") && (
          <FailedRow read={read} text={read.errorTitle} retryLabel="Retry notifications" />
        )}
        {list?.appealsComplete === false && (
          <CardRow className="text-base">Some appeal notifications may be missing.</CardRow>
        )}
        {view.refused === true && (
          <CardRow className="text-base">
            <p role="alert">Could not be marked as read: this browser does not let the site store data.</p>
          </CardRow>
        )}
        {list !== undefined && rows.length === 0 && (
          <CardRow className="text-base">{emptyWords(filter, !list.more && list.appealsComplete)}</CardRow>
        )}
        {visible.map((row) => (
          <CardRow key={row.id} className="flex items-start gap-3 text-sm sm:items-center">
            <StrokeIcon name={ICONS[row.kind]} className="text-klerosUIComponentsSecondaryPurple size-5" />
            {/* Not on the time itself: the row's link lies over it, so a pointer would never find the title there. */}
            <div
              title={fullDate(row.timestamp * 1_000)}
              className="flex min-w-0 flex-1 flex-col gap-x-4 gap-y-1 sm:flex-row sm:items-center sm:justify-between"
            >
              <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <CardRowLink
                  to={paths.case(row.chainId, row.disputeId)}
                  linkAs={RouterLink}
                  onClick={() => {
                    marks.markRead(row);
                  }}
                >
                  {rowWords(row)}
                </CardRowLink>
                <DrawMark row={row} />
              </span>
              <time
                dateTime={new Date(row.timestamp * 1_000).toISOString()}
                className="text-klerosUIComponentsSecondaryText whitespace-nowrap"
              >
                {relativeTime(row.timestamp * 1_000)}
              </time>
            </div>
          </CardRow>
        ))}
        {open && pages > 1 && (
          <CardRow>
            <nav aria-label="Notification pages">
              <CompactPagination
                currentPage={shown}
                numPages={pages}
                callback={(next) => {
                  // The arrow past the last page looks off but can be pressed: it asks for the page shown.
                  if (next !== shown) turn({ filter, open, page: next });
                }}
                label={`${start + 1}–${start + visible.length}${count === undefined ? "" : ` of ${count}`}`}
              />
            </nav>
          </CardRow>
        )}
        {hasToggle && (
          <CardRow className="flex gap-3">
            {/* In line with the rows' words. */}
            <span className="w-5 flex-none" />
            <TextButton
              onPress={() => {
                turn({ filter, open: !open, page: 1 });
              }}
            >
              {open ? "Show fewer" : "Show all"}
            </TextButton>
          </CardRow>
        )}
      </HomeCard>
    </div>
  );
}
