import { keepPreviousData, useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { api } from "@/lib/ipc";
import type { CalendarInfo, EditScope, EventInput, EventInstance, RsvpResponse } from "@/lib/types";

// Query keys start with "calendars" / "events": backend change events invalidate those prefixes.

export const calendarsKey = ["calendars"] as const;

export function useCalendars() {
  return useQuery({ queryKey: calendarsKey, queryFn: api.calendar.calendars });
}

/** Calendar by id. */
export function useCalendarMap(): Map<string, CalendarInfo> {
  const { data } = useCalendars();
  const map = new Map<string, CalendarInfo>();
  data?.forEach((c) => map.set(c.id, c));
  return map;
}

export const eventsKey = (start: Date, end: Date) => ["events", start.toISOString(), end.toISOString()] as const;

const fetchEvents = (start: Date, end: Date) => api.calendar.events(start.toISOString(), end.toISOString());

/** Instances overlapping [start, end). Keeps the previous range on screen while the next loads. */
export function useEvents(start: Date, end: Date) {
  return useQuery({
    queryKey: eventsKey(start, end),
    queryFn: () => fetchEvents(start, end),
    placeholderData: keepPreviousData,
  });
}

/** Synced events whose title contains `query`. Keeps the last results while the next load. */
export function useEventSearch(query: string) {
  const q = query.trim();
  return useQuery({
    queryKey: ["events", "search", q],
    queryFn: () => api.calendar.search(q),
    enabled: q.length > 0,
    placeholderData: keepPreviousData,
  });
}

export function prefetchEvents(qc: QueryClient, start: Date, end: Date) {
  return qc.prefetchQuery({ queryKey: eventsKey(start, end), queryFn: () => fetchEvents(start, end) });
}

export function useEventDetail(calendarId: string | null, eventId: string | null) {
  return useQuery({
    queryKey: ["events", "detail", calendarId, eventId],
    queryFn: () => api.calendar.detail(calendarId!, eventId!),
    enabled: !!calendarId && !!eventId,
    staleTime: 10_000,
  });
}

export function useColors() {
  return useQuery({ queryKey: ["calendars", "colors"], queryFn: api.calendar.colors, staleTime: Infinity });
}

export function useSetCalendarVisible() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ calendarId, visible }: { calendarId: string; visible: boolean }) =>
      api.calendar.setVisible(calendarId, visible),
    onMutate: async ({ calendarId, visible }) => {
      await qc.cancelQueries({ queryKey: calendarsKey });
      const previous = qc.getQueryData<CalendarInfo[]>(calendarsKey);
      qc.setQueryData<CalendarInfo[]>(calendarsKey, (cals) =>
        cals?.map((c) => (c.id === calendarId ? { ...c, visible } : c)),
      );
      return { previous };
    },
    onError: (_e, _v, ctx) => ctx?.previous && qc.setQueryData(calendarsKey, ctx.previous),
  });
}

export function useSetAccountVisible() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ accountId, visible }: { accountId: string; visible: boolean }) =>
      api.calendar.setAccountVisible(accountId, visible),
    onMutate: async ({ accountId, visible }) => {
      await qc.cancelQueries({ queryKey: calendarsKey });
      const previous = qc.getQueryData<CalendarInfo[]>(calendarsKey);
      qc.setQueryData<CalendarInfo[]>(calendarsKey, (cals) =>
        cals?.map((c) => (c.accountId === accountId ? { ...c, visible } : c)),
      );
      return { previous };
    },
    onError: (_e, _v, ctx) => ctx?.previous && qc.setQueryData(calendarsKey, ctx.previous),
  });
}

function useEventMutation<V, R>(fn: (v: V) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSettled: () => qc.invalidateQueries({ queryKey: ["events"] }),
  });
}

export function useCreateEvent() {
  return useEventMutation((input: EventInput) => api.calendar.create(input));
}

export function useUpdateEvent() {
  return useEventMutation(
    ({ calendarId, eventId, input, scope }: { calendarId: string; eventId: string; input: EventInput; scope: EditScope }) =>
      api.calendar.update(calendarId, eventId, input, scope),
  );
}

export function useDeleteEvent() {
  return useEventMutation(({ calendarId, eventId, scope }: { calendarId: string; eventId: string; scope: EditScope }) =>
    api.calendar.remove(calendarId, eventId, scope),
  );
}

export function useRsvp() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ ev, response, scope }: { ev: EventInstance; response: RsvpResponse; scope: EditScope }) =>
      api.calendar.rsvp(ev.calendarId, ev.eventId, response, scope),
    // Show the new answer immediately on the grid.
    onMutate: ({ ev, response, scope }) => {
      qc.setQueriesData<EventInstance[]>({ queryKey: ["events"] }, (list) =>
        Array.isArray(list)
          ? list.map((e) =>
              e.calendarId === ev.calendarId &&
              (e.eventId === ev.eventId || (scope === "all" && ev.recurringEventId && e.recurringEventId === ev.recurringEventId))
                ? { ...e, selfResponse: response }
                : e,
            )
          : list,
      );
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ["events"] }),
  });
}
