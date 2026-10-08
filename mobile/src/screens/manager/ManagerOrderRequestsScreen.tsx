import React, { useCallback, useEffect, useState } from 'react';
import {
  View, Text, ScrollView, TouchableOpacity, ActivityIndicator,
  RefreshControl, Alert, StyleSheet,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect } from '@react-navigation/native';
import { Ionicons } from '@expo/vector-icons';
import { COLORS, SPACING, TYPOGRAPHY } from '../../constants/theme';
import { sa } from '../superadmin/styles';
import DateStrip from '../../components/business/DateStrip';
import TimeSlotRow from '../../components/business/TimeSlotRow';
import PickupScheduleCard from '../../components/PickupScheduleCard';
import PickupAddressCard from '../../components/PickupAddressCard';
import { dateRange, todayIST, currentMinutesIST } from '../../utils/istDates';
import managerApi, {
  ManagerPickupTime, OrderRequestSource, PendingOrderRequest,
} from '../../services/managerApi';

/**
 * ORDER REQUESTS — the Manager's queues, and the pickup they assign.
 *
 * THE TWO PENDING TABS, because there are exactly two sources a booking can
 * come from: a customer (`orders.user_id`) or an establishment
 * (`orders.business_user_id`). The server derives the tab from whichever
 * column is set, so nothing is stored for the split and an order cannot
 * appear in both.
 *
 * A "REQUEST" HERE IS THE ORDER ITSELF, read at status PENDING_APPROVAL. There
 * is no request record beside it, so the order number shown here is the one
 * the Sorter and the Rider will work with after it is accepted — one row, one
 * id, all the way through.
 *
 * ============================================================
 * ACCEPTING NOW MEANS NAMING THE COLLECTION
 * ============================================================
 *
 * A Manager chooses a pickup DATE and TIME on the card before Accept will do
 * anything. The two are one decision — "yes, and we will collect it then" —
 * and the server refuses an acceptance without them, so this is not a
 * courtesy check that could be skipped by a stale build.
 *
 * NOTHING IS PRESELECTED. Defaulting the date to today, or the time to the
 * slot the customer happened to ask for, would let a Manager accept a
 * collection they never actually looked at. Both are deliberate taps.
 *
 * THE TIMES COME FROM THE SERVER, per date, and carry their own availability:
 * on today, one that has already gone by comes back unavailable. The same list
 * validates the acceptance, so the picker cannot offer something the server
 * will refuse.
 *
 * ONLY TIMES STILL AHEAD ARE SHOWN. They used to be listed dimmed and
 * unpressable, so at 6 PM a Manager read a row of twelve dead pills before
 * reaching anything they could tap, and on a late evening order the one or two
 * live times were off the right-hand edge of a scroll. `offeredTimes` drops
 * them instead — see its own note for why the clock is re-read here rather
 * than trusted from the fetch.
 *
 * ============================================================
 * THE THIRD TAB
 * ============================================================
 *
 * Accepting takes an order out of the pending queues, so a pickup that needs
 * moving afterwards would have nowhere to be moved from. "Scheduled" lists
 * the accepted orders that have not been collected yet, soonest first, and
 * the same picker changes the time on one. The status is not touched: the
 * order keeps its place in the flow and only the collection moves.
 */

type Tab = OrderRequestSource | 'SCHEDULED';

/**
 * Is this scheduled pickup still ahead of us, in IST?
 *
 * The Scheduled tab only offers orders that can still be rescheduled, and one
 * whose pickup moment has passed cannot be. The server already leaves those
 * out; this takes them off a screen that was loaded BEFORE the moment passed,
 * so the list does not wait for a refresh to become right.
 *
 * Equal counts as still ahead, to the minute — the same resolution the server
 * uses, so the two drop an order at the same time. A pickup with no time is
 * kept until its date is over, matching the server's end-of-day treatment.
 */
function pickupStillAhead(
  date: string | null | undefined,
  time: string | null | undefined,
  todayKey: string,
  nowMinutes: number
): boolean {
  if (!date) return true;
  if (date > todayKey) return true;
  if (date < todayKey) return false;
  if (!time) return true;
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m >= nowMinutes;
}

/**
 * The times still worth offering on a date: available, and — on today — not
 * yet come round.
 *
 * THE CLOCK IS READ HERE, not taken from the fetch. `available` was decided by
 * the server at the moment the list was asked for, and a Manager can sit on an
 * open card for longer than the gap between two times — the row would then
 * still be offering 6:00 PM at ten past. `start_minutes` travels on every time
 * for exactly this, so the cutoff is re-applied on each render.
 *
 * STRICTLY LATER, never equal: `resolvePickupAssignment` refuses a time equal
 * to now, so offering one would be offering a refusal.
 */
function offeredTimes(
  times: ManagerPickupTime[],
  dateKey: string,
  todayKey: string,
  nowMinutes: number
): ManagerPickupTime[] {
  return times.filter((time) => {
    if (!time.available) return false;
    if (dateKey !== todayKey) return true;
    return time.start_minutes > nowMinutes;
  });
}

const TABS: Array<{ key: Tab; label: string }> = [
  { key: 'CUSTOMER', label: 'Customer' },
  { key: 'BUSINESS', label: 'Business' },
  { key: 'SCHEDULED', label: 'Scheduled' },
];

/**
 * How far ahead a collection may be booked.
 *
 * Two weeks is enough for any real arrangement and short enough that the
 * strip stays scannable. The server does not cap the date — it only refuses
 * the past — so this is the app being reasonable, not a rule.
 */
const PICKUP_DAYS_AHEAD = 14;

/** `2026-09-01` + `09:00:00`/`11:00:00` -> `1 Sep, 09:00–11:00`. */
function slot(date?: string | null, start?: string | null, end?: string | null): string {
  const day = date ? new Date(date) : null;
  const dayText = day && !Number.isNaN(day.getTime())
    ? day.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
    : '';
  const window = start && end ? `${String(start).slice(0, 5)}–${String(end).slice(0, 5)}` : '';
  return [dayText, window].filter(Boolean).join(', ');
}

function when(value?: string | null): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString(undefined, {
    day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit',
  });
}

/**
 * How long a request counts as NEW.
 *
 * A day, because this queue is worked through daily: anything booked since
 * the last pass is what a Manager has not seen yet. Older requests are still
 * highlighted as awaiting acceptance -- they have just stopped being news.
 */
const NEW_FOR_HOURS = 24;

/** Hours since `value`, or Infinity when it cannot be read as a date. */
function hoursSince(value?: string | null): number {
  if (!value) return Infinity;
  const then = new Date(value).getTime();
  if (Number.isNaN(then)) return Infinity;
  return (Date.now() - then) / 3_600_000;
}

/**
 * How often the open queue is re-read.
 *
 * Fifteen seconds: long enough to be unnoticeable, short enough that the
 * other approver's card goes before anyone is likely to press it.
 */
const REFRESH_MS = 15_000;

/** What a Manager has chosen on one card, before it is submitted. */
interface DraftPickup {
  date: string | null;
  timeId: string | null;
}

export default function ManagerOrderRequestsScreen({ navigation, route }: any) {
  const [tab, setTab] = useState<Tab>(
    route?.params?.source === 'BUSINESS' ? 'BUSINESS' : 'CUSTOMER'
  );
  const [rows, setRows] = useState<PendingOrderRequest[]>([]);
  const [counts, setCounts] = useState({ CUSTOMER: 0, BUSINESS: 0 });
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [submitting, setSubmitting] = useState<string | null>(null);
  /**
   * Orders this screen has already accepted, so Accept cannot fire twice.
   *
   * `load()` normally moves an accepted order to the Scheduled tab, which
   * takes its Accept button away. That re-read is the real guard, but it is
   * a round trip: if it is slow, fails, or races another Manager doing the
   * same thing, the card can sit there pending with a live button. Holding
   * the ids locally closes that window without touching the server's own
   * rule, which still has the final say and answers 409.
   */
  const [accepted, setAccepted] = useState<Record<string, true>>({});
  const [error, setError] = useState('');

  /*
   * THE DRAFT PICKUP, PER ORDER ID.
   *
   * Keyed by id rather than held as one selection for the screen, because
   * several cards are visible at once and a Manager part-way through
   * scheduling one must not have it changed by touching another. This is what
   * keeps one order's collection from ever reaching a different order.
   */
  const [drafts, setDrafts] = useState<Record<string, DraftPickup>>({});

  /** Which already-scheduled orders have their picker open. */
  const [editing, setEditing] = useState<Record<string, boolean>>({});

  /*
   * The time lists, cached by date.
   *
   * Availability depends only on the DATE, never on the order, so two cards
   * scheduled for the same day share one fetch. Cleared whenever the list is
   * reloaded, so a screen left open across a slot boundary re-reads what is
   * still bookable rather than trusting a list from an hour ago.
   */
  const [timesByDate, setTimesByDate] = useState<Record<string, ManagerPickupTime[]>>({});
  const [loadingTimes, setLoadingTimes] = useState<Record<string, boolean>>({});

  /** The dates offered: today in IST, and the fortnight after it. */
  const dates = dateRange(todayIST(), PICKUP_DAYS_AHEAD);

  const load = useCallback(async () => {
    setError('');
    try {
      if (tab === 'SCHEDULED') {
        /*
         * The counts belong to the two pending tabs, and are fetched here too
         * so their badges stay right while a Manager works in this one.
         */
        const [list, tally] = await Promise.all([
          managerApi.getScheduledOrders(),
          managerApi.getOrderRequestCounts(),
        ]);
        setRows(list);
        setCounts(tally);
      } else {
        /*
         * Both the list and the counts, so the OTHER tab's badge is right too —
         * a Manager working through Customer Requests should see business ones
         * arriving without switching to look.
         */
        const [list, tally] = await Promise.all([
          managerApi.getOrderRequests(tab),
          managerApi.getOrderRequestCounts(),
        ]);
        setRows(list);
        setCounts(tally);
      }
      // A reload is also the moment to stop trusting cached availability.
      setTimesByDate({});
    } catch (e: any) {
      setError(e?.response?.data?.message || e.message || 'Could not load the requests');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [tab]);

  // Re-read on focus, so a booking placed while this screen was in the
  // background appears on return without anything having to push it.
  /**
   * RE-READ WHILE THE SCREEN IS OPEN, not only when it is opened.
   *
   * A Manager and a Super Admin work this same queue and either may accept.
   * The database settles the race -- the row is locked and its status
   * checked inside the transaction, so the second acceptance gets a 409 --
   * but the loser would otherwise keep a live Accept button until they
   * happened to refresh, and pressing it would fail rather than simply not
   * being offered.
   *
   * POLLED RATHER THAN PUSHED, which is this project's existing answer: the
   * backend emits `order-request:taken`, but the app has no socket client
   * (see the note in `riderStore`) and adding one is a dependency decision
   * rather than something to slip in with a feature. The emit is already
   * there for whenever a listener exists.
   *
   * Stopped on blur by `useFocusEffect`'s cleanup, so a screen nobody is
   * looking at makes no requests.
   */
  useFocusEffect(useCallback(() => {
    load();
    const timer = setInterval(() => {
      // Never mid-submit: a re-read that lands between the accept and its
      // own reload would redraw the card the operator is already acting on.
      if (!submitting) load();
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [load, submitting]));

  /*
   * THE SCHEDULED TAB KEEPS ITSELF CURRENT.
   *
   * `clock` ticks every 30 seconds so an order drops off the moment its
   * pickup time passes, without anything being fetched. Every second tick
   * also re-reads the list quietly, which is how an order a rider has just
   * collected leaves without the Manager having to pull to refresh.
   *
   * The re-read is SKIPPED while a picker is open: it clears the cached
   * times, and pulling those out from under a Manager part-way through
   * choosing one would be worse than a list that is a minute behind.
   */
  const [clock, setClock] = useState(0);
  const anyPickerOpen = Object.values(editing).some(Boolean);
  useEffect(() => {
    if (tab !== 'SCHEDULED') return undefined;
    const timer = setInterval(() => setClock((c) => c + 1), 30 * 1000);
    return () => clearInterval(timer);
  }, [tab]);
  useEffect(() => {
    if (tab === 'SCHEDULED' && clock > 0 && clock % 2 === 0 && !anyPickerOpen) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clock]);

  /**
   * The times bookable on a date, fetched once and remembered.
   *
   * Failure is silent and leaves the date with no times, which the picker
   * reports in place of the row — a Manager sees "no times" and can pick
   * another date, rather than an error banner over the whole screen for
   * something that only affects one card.
   */
  const ensureTimes = useCallback(async (dateKey: string) => {
    if (timesByDate[dateKey] || loadingTimes[dateKey]) return;
    setLoadingTimes((prev) => ({ ...prev, [dateKey]: true }));
    try {
      const times = await managerApi.getPickupTimes(dateKey);
      setTimesByDate((prev) => ({ ...prev, [dateKey]: times }));
    } catch {
      setTimesByDate((prev) => ({ ...prev, [dateKey]: [] }));
    } finally {
      setLoadingTimes((prev) => ({ ...prev, [dateKey]: false }));
    }
  }, [timesByDate, loadingTimes]);

  /*
   * KEEPS EVERY OPEN CARD SUPPLIED WITH TIMES.
   *
   * `load` empties the cache, so a card whose date was chosen before an
   * accept would otherwise be left waiting on a list nothing is fetching —
   * a spinner that never resolves. Re-asking for every date currently
   * selected closes that gap wherever the cache is emptied, rather than at
   * each of the places that empties it.
   *
   * It settles: `ensureTimes` returns immediately once a date is cached or in
   * flight, so the re-run this effect's own state change causes does nothing.
   */
  useEffect(() => {
    for (const draft of Object.values(drafts)) {
      if (draft.date) void ensureTimes(draft.date);
    }
  }, [drafts, ensureTimes]);

  const pickDate = useCallback((orderId: string, dateKey: string) => {
    setDrafts((prev) => ({
      ...prev,
      /*
       * The time is cleared with the date, always. A time chosen for tomorrow
       * is not necessarily bookable today, and silently carrying it over is
       * how a Manager ends up submitting a collection in the past.
       */
      [orderId]: { date: dateKey, timeId: null },
    }));
    void ensureTimes(dateKey);
  }, [ensureTimes]);

  const pickTime = useCallback((orderId: string, timeId: string) => {
    setDrafts((prev) => ({
      ...prev,
      [orderId]: { date: prev[orderId]?.date ?? null, timeId },
    }));
  }, []);

  /**
   * Accept, or reschedule — the same submission with a different verb.
   *
   * RE-READ, don't patch. The server decides what happens to the row and this
   * screen shows the consequence; removing or rewriting it from local state
   * would be the app asserting an outcome it did not witness.
   */
  const submit = useCallback(async (
    row: PendingOrderRequest,
    mode: 'ACCEPT' | 'RESCHEDULE'
  ) => {
    const draft = drafts[row.id];
    if (submitting || !draft?.date || !draft?.timeId) return;

    setSubmitting(row.id);
    setError('');
    try {
      const pickup = { pickupDate: draft.date, pickupTime: draft.timeId };
      if (mode === 'ACCEPT') {
        await managerApi.acceptOrderRequest(row.id, pickup);
        // Marked before the re-read, so the button is dead for the whole
        // round trip rather than only once the new list arrives.
        setAccepted((prev) => ({ ...prev, [row.id]: true }));
      } else {
        await managerApi.reschedulePickup(row.id, pickup);
      }

      // The draft has become a fact; keeping it would leave a stale selection
      // sitting on a card that now shows the real thing.
      setDrafts((prev) => {
        const next = { ...prev };
        delete next[row.id];
        return next;
      });
      setEditing((prev) => ({ ...prev, [row.id]: false }));
      await load();
    } catch (e: any) {
      /*
       * A 409 is the rule speaking — the order moved on between this list
       * loading and the tap — and a 400 is the pickup being refused. Both
       * carry the wording the Manager should see, and re-reading shows the
       * queue as it now is.
       */
      setError(
        e?.response?.data?.message || e.message
          || (mode === 'ACCEPT'
            ? 'That request could not be accepted.'
            : 'That pickup could not be changed.')
      );
      await load();
    } finally {
      setSubmitting(null);
    }
  }, [drafts, submitting, load]);

  /*
   * NOW, read on every render — `clock` above is what makes the screen
   * re-render — so both the picker's cutoff and the Scheduled tab's filter are
   * always judged against the current minute rather than against whenever this
   * screen happened to load.
   */
  const todayKey = todayIST();
  const nowMinutes = currentMinutesIST();

  const confirmAccept = (row: PendingOrderRequest) => {
    // The button is already disabled once accepted; this makes that true
    // even if a queued tap arrives after the state changed.
    if (accepted[row.id]) return;

    const draft = drafts[row.id];
    /*
     * Looked up among the times STILL OFFERED, not among everything fetched.
     * A Manager who chose 6:00 PM and then left the card open until 6:05 has a
     * selection the server will refuse, and this is where that is caught —
     * with wording about the time having passed, rather than the generic
     * "choose a date and time" below, which would be untrue and baffling.
     */
    const offered = draft?.date
      ? offeredTimes(timesByDate[draft.date] ?? [], draft.date, todayKey, nowMinutes)
      : [];
    const chosen = offered.find((time) => time.id === draft?.timeId);

    if (draft?.date && draft?.timeId && !chosen) {
      setError('That pickup time has just passed. Please choose a later time.');
      return;
    }

    // Guarded rather than assumed: the button is disabled without a full
    // selection, and this is what makes that true even if it were not.
    if (!draft?.date || !chosen) {
      setError('Choose a pickup date and time before accepting this order.');
      return;
    }

    Alert.alert(
      'Accept this order?',
      `${row.order_number}\n${row.customer_name}\n\n`
        + `Pickup: ${chosen.label} on ${draft.date}\n\n`
        + 'It will be marked Order Placed and passed to the sorter and rider teams, '
        + 'and the customer will see this pickup time.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Accept', onPress: () => submit(row, 'ACCEPT') },
      ]
    );
  };

  /** The date-and-time picker, shared by accepting and rescheduling. */
  const renderPicker = (row: PendingOrderRequest) => {
    const draft = drafts[row.id];
    const fetched = draft?.date ? timesByDate[draft.date] : undefined;
    /*
     * ONLY WHAT IS STILL AHEAD. `undefined` means the fetch has not landed and
     * must stay distinguishable from "nothing left", which is why the filter
     * is applied to the list and not folded into the lookup above: one shows a
     * spinner, the other shows the "choose another date" line.
     */
    const times =
      fetched && draft?.date
        ? offeredTimes(fetched, draft.date, todayKey, nowMinutes)
        : undefined;

    return (
      <View style={{ gap: SPACING.xs, marginTop: SPACING.sm }}>
        <Text style={sa.label}>
          Pickup date <Text style={sa.required}>*</Text>
        </Text>
        <DateStrip
          dates={dates}
          selected={draft?.date ?? null}
          onSelect={(dateKey) => pickDate(row.id, dateKey)}
          label="Pickup date"
        />

        <Text style={[sa.label, { marginTop: SPACING.xs }]}>
          Pickup time <Text style={sa.required}>*</Text>
        </Text>
        {!draft?.date ? (
          <Text style={sa.tdMuted}>Choose a date first.</Text>
        ) : times === undefined ? (
          <ActivityIndicator size="small" color={COLORS.Primary} />
        ) : (
          <TimeSlotRow
            slots={times}
            selectedId={draft?.timeId ?? null}
            onSelect={(timeId) => pickTime(row.id, timeId)}
            label="Pickup time"
            emptyText="No pickup times are left on this date. Please choose another date."
          />
        )}
      </View>
    );
  };

  const isScheduledTab = tab === 'SCHEDULED';

  /*
   * EVERY ACCEPTED, NOT-YET-COLLECTED ORDER stays on the Scheduled tab, so a
   * Manager or Super Admin can reschedule it at any time — including after
   * its pickup time has passed. Those are marked "Pickup time passed" on
   * their card instead of being hidden.
   */
  const visibleRows = rows;

  return (
    <SafeAreaView style={sa.container} edges={['top']}>
      <View style={sa.header}>
        <TouchableOpacity
          style={sa.iconBtn}
          onPress={() => navigation.goBack()}
          accessibilityLabel="Go back"
        >
          <Ionicons name="arrow-back" size={22} color={COLORS.TextPrimary} />
        </TouchableOpacity>
        <Text style={sa.headerTitle}>Order Requests</Text>
      </View>

      {/* Two pending queues, and the accepted collections. Each pending tab
          carries its own waiting count. */}
      <View style={sa.tabs}>
        {TABS.map((option) => {
          const on = tab === option.key;
          const count = option.key === 'SCHEDULED'
            ? 0
            : counts[option.key as OrderRequestSource];
          return (
            <TouchableOpacity
              key={option.key}
              style={[sa.tab, on && sa.tabActive]}
              onPress={() => { setLoading(true); setTab(option.key); }}
              accessibilityRole="tab"
              accessibilityState={{ selected: on }}
              accessibilityLabel={
                option.key === 'SCHEDULED'
                  ? 'Scheduled pickups'
                  : `${option.label} requests, ${count} waiting`
              }
            >
              <Text style={[sa.tabText, on && sa.tabTextActive]}>
                {option.label}{count > 0 ? ` (${count})` : ''}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>

      {loading ? (
        <View style={sa.centered}>
          <ActivityIndicator size="large" color={COLORS.Primary} />
        </View>
      ) : (
        <ScrollView
          contentContainerStyle={sa.scroll}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => { setRefreshing(true); load(); }}
            />
          }
        >
          {!!error && (
            <View style={sa.errorBox}>
              <Ionicons name="alert-circle-outline" size={16} color={COLORS.Error} />
              <Text style={sa.errorText}>{error}</Text>
            </View>
          )}

          {visibleRows.length === 0 ? (
            <Text style={sa.empty}>
              {isScheduledTab
                ? 'No accepted orders are waiting to be collected.'
                : `No ${tab === 'CUSTOMER' ? 'customer' : 'business'} orders are waiting.`}
            </Text>
          ) : (
            visibleRows.map((row) => {
              const draft = drafts[row.id];
              const ready = !!draft?.date && !!draft?.timeId;
              const busy = submitting === row.id;
              const open = !!editing[row.id];

              /*
               * STILL WAITING ON A MANAGER.
               *
               * The pending tabs are exactly the orders nobody has accepted,
               * so the highlight marks every card on them -- and drops off
               * the moment this Manager accepts one, before the list has
               * even been re-read. The Scheduled tab is accepted work and is
               * never highlighted.
               */
              const isAccepted = !!accepted[row.id];
              const awaiting = !isScheduledTab && !isAccepted;
              // Booked in the last day: worth telling apart from a request
              // that has been sitting in the queue.
              const isNew = awaiting && hoursSince(row.created_at) < NEW_FOR_HOURS;

              return (
                <View key={row.id} style={[sa.card, awaiting && local.cardAwaiting]}>
                  {awaiting && (
                    <View style={[local.badge, isNew && local.badgeNew]}>
                      <Ionicons
                        name={isNew ? 'sparkles' : 'time-outline'}
                        size={12}
                        color={COLORS.Surface}
                      />
                      <Text style={local.badgeText}>
                        {isNew ? 'NEW' : 'AWAITING ACCEPTANCE'}
                      </Text>
                    </View>
                  )}

                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: SPACING.sm }}>
                    <Text style={[sa.cardTitle, sa.flex]} numberOfLines={1}>
                      {row.customer_name}
                    </Text>
                    <Text style={sa.cardTitle}>₹{Number(row.total).toFixed(2)}</Text>
                  </View>

                  {/* The order number the Sorter and Rider will see. Same row. */}
                  <Text style={sa.cardMeta} numberOfLines={1}>
                    {row.order_number}
                    {/* On the Scheduled tab the two queues are mixed, so each
                        row says which it came from. */}
                    {isScheduledTab ? ` · ${row.source === 'BUSINESS' ? 'Business' : 'Customer'}` : ''}
                    {row.laundry_type ? ` · ${row.laundry_type}` : ''}
                    {row.item_count ? ` · ${row.item_count} item(s)` : ''}
                    {/* Only when the order actually has one. A "0 kg" would be
                        a claim about the laundry; nothing at all is the truth
                        when no item in it carries a weight. */}
                    {row.total_weight_kg ? ` · ${Number(row.total_weight_kg).toFixed(2)} kg` : ''}
                  </Text>

                  {/* What the customer or business asked for when booking.
                      Shown as CONTEXT for the Manager's own choice, and only
                      on the pending tabs — once a collection is assigned, the
                      assignment is what matters and a second time beside it
                      would only invite confusion. */}
                  {!isScheduledTab
                    && !!slot(row.pickup_date, row.pickup_slot_start, row.pickup_slot_end) && (
                    <Text style={sa.cardLine}>
                      Requested: {slot(row.pickup_date, row.pickup_slot_start, row.pickup_slot_end)}
                    </Text>
                  )}
                  {!!row.customer_contact && (
                    <Text style={sa.cardLine}>Contact: {row.customer_contact}</Text>
                  )}
                  {!!row.special_notes && (
                    <Text style={sa.cardLine} numberOfLines={3}>Notes: {row.special_notes}</Text>
                  )}
                  <Text style={sa.tdMuted}>Booked {when(row.created_at)}</Text>

                  {/*
                    WHERE THIS ORDER IS TO BE COLLECTED FROM.

                    THE MANAGER IS DECIDING WHEN A RIDER GOES THERE, and until
                    now this queue did not say where "there" was. That was
                    tolerable while every order pointed at an address the
                    customer had used before; it is not for an address TYPED
                    for this one order, which nobody has ever been to and
                    which the card marks as such.

                    The SAME component the customer sees, so the two are
                    never looking at different text. It renders nothing for a
                    business booking, which is collected from the
                    establishment named above.
                  */}
                  <PickupAddressCard address={row.pickup_address} variant="plain" />

                  {isScheduledTab ? (
                    <>
                      {/* The assigned collection, rendered by the SAME
                          component the customer and the business see, so a
                          Manager is looking at exactly what they are. */}
                      <PickupScheduleCard
                        date={row.assigned_pickup_date}
                        time={row.assigned_pickup_time}
                        title="Pickup Scheduled"
                        variant="plain"
                      />
                      {!pickupStillAhead(
                        row.assigned_pickup_date,
                        row.assigned_pickup_time,
                        todayKey,
                        nowMinutes
                      ) ? (
                        <Text style={{ color: COLORS.Error, fontWeight: '700', marginTop: 4 }}>
                          Pickup time passed — not collected yet. You can reschedule it.
                        </Text>
                      ) : null}

                      {open ? (
                        <>
                          {renderPicker(row)}
                          <View style={sa.rowBtns}>
                            <TouchableOpacity
                              style={[sa.buttonGhost, sa.flex]}
                              onPress={() => setEditing((prev) => ({ ...prev, [row.id]: false }))}
                              disabled={busy}
                              accessibilityRole="button"
                              accessibilityLabel="Cancel changing the pickup"
                            >
                              <Text style={sa.buttonGhostText}>Cancel</Text>
                            </TouchableOpacity>
                            <TouchableOpacity
                              style={[sa.button, sa.flex, (!ready || busy) && sa.buttonDisabled]}
                              onPress={() => submit(row, 'RESCHEDULE')}
                              disabled={!ready || submitting !== null}
                              accessibilityRole="button"
                              accessibilityLabel={`Save the new pickup for order ${row.order_number}`}
                              accessibilityState={{ disabled: !ready || submitting !== null }}
                            >
                              {busy ? (
                                <ActivityIndicator color={COLORS.Surface} />
                              ) : (
                                <Text style={sa.buttonText}>Save pickup</Text>
                              )}
                            </TouchableOpacity>
                          </View>
                        </>
                      ) : (
                        <TouchableOpacity
                          style={[sa.buttonGhost, { marginTop: SPACING.sm }]}
                          onPress={() => setEditing((prev) => ({ ...prev, [row.id]: true }))}
                          disabled={submitting !== null}
                          accessibilityRole="button"
                          accessibilityLabel={`Change the pickup for order ${row.order_number}`}
                        >
                          <Text style={sa.buttonGhostText}>Change pickup</Text>
                        </TouchableOpacity>
                      )}
                    </>
                  ) : (
                    <>
                      {renderPicker(row)}

                      {/* Says WHY the button is not available yet, rather than
                          leaving a dimmed control with no explanation. */}
                      {!ready && !isAccepted && (
                        <Text style={[sa.tdMuted, { marginTop: SPACING.xs }]}>
                          Choose a pickup date and time to accept this order.
                        </Text>
                      )}
                      {isAccepted && (
                        <Text style={[sa.tdMuted, { marginTop: SPACING.xs }]}>
                          Already accepted. It moves to Scheduled on the next refresh.
                        </Text>
                      )}

                      <TouchableOpacity
                        style={[
                          sa.button,
                          { marginTop: SPACING.sm },
                          (!ready || busy || isAccepted) && sa.buttonDisabled,
                        ]}
                        onPress={() => confirmAccept(row)}
                        disabled={!ready || submitting !== null || isAccepted}
                        accessibilityRole="button"
                        accessibilityLabel={
                          isAccepted
                            ? `Order ${row.order_number} has already been accepted`
                            : `Accept order ${row.order_number}`
                        }
                        accessibilityState={{
                          disabled: !ready || submitting !== null || isAccepted,
                        }}
                      >
                        {busy ? (
                          <ActivityIndicator color={COLORS.Surface} />
                        ) : (
                          <Text style={sa.buttonText}>
                            {isAccepted ? 'Accepted' : 'Accept'}
                          </Text>
                        )}
                      </TouchableOpacity>
                    </>
                  )}
                </View>
              );
            })
          )}

          <Text
            style={{
              fontFamily: TYPOGRAPHY.fontFamily,
              fontSize: TYPOGRAPHY.sizes.xs,
              color: COLORS.TextSecondary,
              marginTop: SPACING.md,
              lineHeight: 18,
            }}
          >
            {isScheduledTab
              ? 'Changing a pickup moves only the collection — the order keeps its '
                + 'status and its place in the flow. The customer and the business '
                + 'both see the new time.'
              : 'Accepting marks the order Order Placed and records the pickup you '
                + 'choose. It is the same order throughout — the sorter and rider '
                + 'teams see the number shown above.'}
          </Text>
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

/*
 * Local to this screen. `sa` is shared with the Super Admin screens, so the
 * highlight is defined here rather than added there.
 */
const local = StyleSheet.create({
  /* A left edge and a tint, not a full-strength fill: the card still has to
     be read, and the picker inside it keeps its own contrast. */
  cardAwaiting: {
    borderLeftWidth: 4,
    borderLeftColor: COLORS.Primary,
    backgroundColor: COLORS.Background,
  },
  badge: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: SPACING.xs,
    paddingVertical: 3,
    borderRadius: 999,
    backgroundColor: COLORS.TextSecondary,
    marginBottom: SPACING.xs,
  },
  /* Only the genuinely new ones take the primary colour, so a queue of old
     requests does not drown out today's. */
  badgeNew: { backgroundColor: COLORS.Primary },
  badgeText: {
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.5,
    color: COLORS.Surface,
  },
});
