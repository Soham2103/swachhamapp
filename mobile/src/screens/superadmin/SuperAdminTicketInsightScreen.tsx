import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  ActivityIndicator,
  RefreshControl,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useNavigation } from '@react-navigation/native';

import { COLORS, SPACING, TYPOGRAPHY, BORDER_RADIUS } from '../../constants/theme';
import { sa } from './styles';
import SorterCalendar from '../../components/sorter/SorterCalendar';
import { todayIST, formatLongDateIST } from '../../utils/istDates';
import { extractErrorMessage } from '../../services/api';
import ticketApi, { Ticket, TicketStatus } from '../../services/ticketApi';
import { STATUS_TONE } from '../tickets/TicketsScreen';

/**
 * TICKET INSIGHT — every ticket raised on one day, and where each stands.
 *
 * A READ, AND NOTHING ELSE. It raises nothing, answers nothing and changes
 * no status; the ticket workflow is untouched and a tap opens the SAME
 * `TicketDetailScreen` every other role already uses. This screen exists to
 * answer "what came in that day, and what happened to it" in one place,
 * which the main Tickets list cannot: that one is a working queue across all
 * time, filtered by status.
 *
 * THE DAY IS THE DAY THE TICKET WAS RAISED. `date_from` and `date_to` are
 * both set to the selected date, and the server compares them against
 * `DATE(t.created_at)`. A ticket raised on the 3rd and resolved on the 5th
 * belongs to the 3rd here, and shows its CURRENT status -- that pairing is
 * the insight, so filtering by when it was resolved would defeat it.
 *
 * NOTHING WIDENS THE SCOPE. `listTickets` decides what an actor may read
 * from the actor itself, and a Super Admin reads everything. This screen
 * passes only a date; it cannot ask for rows it may not see, and being
 * registered inside SuperAdminStack is what keeps anyone else off it.
 */

/** Newest first: the last thing raised that day is the likeliest interest. */
const SORT_NEWEST_FIRST = (a: Ticket, b: Ticket) =>
  new Date(b.created_at).getTime() - new Date(a.created_at).getTime();

/** The order the summary reads in: open work first, finished work last. */
const STATUS_ORDER: TicketStatus[] = [
  'OPEN',
  'IN_PROGRESS',
  'WAITING_FOR_RESPONSE',
  'RESOLVED',
  'CLOSED',
];

/** `2026-09-29T14:05:00Z` -> `2:05 pm`. Empty when unreadable. */
function clockOf(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  return at.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

export default function SuperAdminTicketInsightScreen() {
  const navigation = useNavigation<any>();

  /*
   * A RANGE, with a single day as the case where both ends are equal.
   *
   * One date was the original control and is still the common question --
   * "what came in today" -- so From and To start on the same day and the
   * screen opens exactly as it did. Widening To is what makes it a range;
   * the server already took `date_from` and `date_to` as two values, so
   * nothing about the query changed.
   */
  const [from, setFrom] = useState<string>(todayIST());
  const [to, setTo] = useState<string>(todayIST());
  const [picking, setPicking] = useState<'from' | 'to' | null>(null);

  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');

  /**
   * Re-reads whenever the date changes, which is the whole control.
   *
   * `date_from` and `date_to` are the SAME day: the existing filter is a
   * range, and one day is the degenerate case of it. No new endpoint and no
   * new query were needed.
   */
  const load = useCallback(
    async (refreshing = false) => {
      if (refreshing) setRefreshing(true);
      else setLoading(true);
      setError('');
      try {
        const response = await ticketApi.list({ date_from: from, date_to: to, limit: 200 });
        setTickets([...(response.data?.tickets ?? [])].sort(SORT_NEWEST_FIRST));
      } catch (e: any) {
        setError(extractErrorMessage(e, 'Could not load tickets for that day.'));
        // Cleared rather than left behind: a list under a date it does not
        // belong to is worse than an empty one with the error above it.
        setTickets([]);
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [from, to]
  );

  useEffect(() => {
    void load();
  }, [load]);

  /** How the day broke down, in a fixed order so it does not jump about. */
  const counts = useMemo(() => {
    const byStatus = new Map<TicketStatus, number>();
    tickets.forEach((t) => byStatus.set(t.status, (byStatus.get(t.status) ?? 0) + 1));
    return STATUS_ORDER.filter((s) => (byStatus.get(s) ?? 0) > 0).map((s) => ({
      status: s,
      count: byStatus.get(s) as number,
      // The server's own wording, so this screen cannot drift from the rest.
      label: tickets.find((t) => t.status === s)?.status_label ?? s,
    }));
  }, [tickets]);

  const isToday = from === todayIST() && to === todayIST();
  const isSingleDay = from === to;

  /** Caught here as well as on the server, so it cannot reach a request. */
  const rangeError = to < from ? 'The end date cannot be earlier than the start date.' : '';

  /** "29 September 2026" for one day, "1 to 29 September 2026" for a range. */
  const periodLabel = isSingleDay
    ? formatLongDateIST(from)
    : `${formatLongDateIST(from)} to ${formatLongDateIST(to)}`;

  return (
    <SafeAreaView style={sa.container} edges={['top']}>
      <View style={sa.header}>
        <TouchableOpacity
          style={sa.iconBtn}
          onPress={() => navigation.goBack()}
          accessibilityRole="button"
          accessibilityLabel="Go back"
        >
          <Ionicons name="arrow-back" size={22} color={COLORS.TextPrimary} />
        </TouchableOpacity>
        <Text style={sa.headerTitle}>Ticket Insight</Text>
      </View>

      <ScrollView
        contentContainerStyle={sa.scroll}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={() => load(true)} />
        }
      >
        {/* ---- THE PERIOD ----
            The field-plus-calendar the rest of the admin side uses, so this
            reads as the same control. Both ends start on today, so the
            screen opens on "what came in today" and widening To is what
            makes it a range. maxDate is today: a ticket cannot have been
            raised on a day that has not happened. */}
        <View style={{ flexDirection: 'row', gap: SPACING.sm }}>
          <View style={sa.flex}>
            <Text style={sa.label}>FROM</Text>
            <TouchableOpacity
              style={[sa.selectRow, sa.selectRowFilled]}
              onPress={() => setPicking('from')}
              accessibilityRole="button"
              accessibilityLabel={`Start date ${formatLongDateIST(from)}. Tap to change.`}
            >
              <Ionicons name="calendar-outline" size={18} color={COLORS.Primary} />
              <Text style={[sa.selectValue, local.dateText]} numberOfLines={1}>
                {formatLongDateIST(from)}
              </Text>
            </TouchableOpacity>
          </View>

          <View style={sa.flex}>
            <Text style={sa.label}>TO</Text>
            <TouchableOpacity
              style={[
                sa.selectRow,
                sa.selectRowFilled,
                rangeError ? { borderColor: COLORS.Error, borderWidth: 2 } : null,
              ]}
              onPress={() => setPicking('to')}
              accessibilityRole="button"
              accessibilityLabel={`End date ${formatLongDateIST(to)}. Tap to change.`}
            >
              <Ionicons name="calendar-outline" size={18} color={COLORS.Primary} />
              <Text style={[sa.selectValue, local.dateText]} numberOfLines={1}>
                {formatLongDateIST(to)}
              </Text>
            </TouchableOpacity>
          </View>
        </View>

        {rangeError ? (
          <Text style={[sa.errorText, { marginTop: SPACING.xs }]}>{rangeError}</Text>
        ) : isToday ? (
          <View style={[local.todayPill, { alignSelf: 'flex-start', marginTop: SPACING.xs }]}>
            <Text style={local.todayPillText}>TODAY</Text>
          </View>
        ) : null}

        {/* Says plainly which day is on screen and what "that day" means,
            because a ticket's date and its status come from different
            moments and the two are easy to conflate. */}
        <Text style={sa.cardMeta}>
          Tickets RAISED on this day, each showing the status it holds now.
        </Text>

        {loading ? (
          <ActivityIndicator style={{ marginTop: SPACING.xl }} size="large" color={COLORS.Primary} />
        ) : (
          <>
            {!!error && (
              <View style={[sa.errorBox, { marginTop: SPACING.md }]}>
                <Ionicons name="alert-circle-outline" size={16} color={COLORS.Error} />
                <Text style={sa.errorText}>{error}</Text>
              </View>
            )}

            {/* ---- THE DAY AT A GLANCE ----
                Only the statuses actually present, so the row is an answer
                rather than a grid of zeroes. */}
            <View style={local.summary}>
              <Text style={local.summaryTotal}>
                {tickets.length} ticket{tickets.length === 1 ? '' : 's'}
              </Text>
              {counts.length > 0 && (
                <View style={local.countRow}>
                  {counts.map(({ status, count, label }) => {
                    const tone = STATUS_TONE[status] || STATUS_TONE.OPEN;
                    return (
                      <View key={status} style={[local.countPill, { backgroundColor: tone.bg }]}>
                        <Text style={[local.countPillText, { color: tone.fg }]}>
                          {label} {count}
                        </Text>
                      </View>
                    );
                  })}
                </View>
              )}
            </View>

            {tickets.length === 0 && !error ? (
              <Text style={[sa.empty, { marginTop: SPACING.lg }]}>
                No tickets were raised {isSingleDay ? 'on' : 'between'} {periodLabel}.
              </Text>
            ) : (
              tickets.map((t) => {
                const tone = STATUS_TONE[t.status] || STATUS_TONE.OPEN;
                return (
                  <TouchableOpacity
                    key={t.id}
                    style={sa.card}
                    activeOpacity={0.85}
                    /* The SAME detail screen every other role opens. This
                       section adds a way in, not a second way to work. */
                    onPress={() =>
                      navigation.navigate('TicketDetailScreen', { ticketId: t.id })
                    }
                    accessibilityRole="button"
                    accessibilityLabel={`Ticket ${t.ticket_number}, ${t.title}, ${t.status_label}`}
                  >
                    <View style={local.cardTop}>
                      <Text style={sa.cardTitle}>{t.ticket_number}</Text>
                      <View style={[local.statusPill, { backgroundColor: tone.bg }]}>
                        <Text style={[local.statusPillText, { color: tone.fg }]}>
                          {t.status_label}
                        </Text>
                      </View>
                    </View>

                    <Text style={sa.cardLine} numberOfLines={2}>{t.title}</Text>

                    <Text style={sa.cardMeta} numberOfLines={1}>
                      {t.category_label}
                      {' · '}
                      {clockOf(t.created_at)}
                      {' · '}
                      {t.created_by_name} ({t.created_by_role.toLowerCase()})
                    </Text>

                    {/* Only when the ticket actually carries them. */}
                    {(t.business_name || t.order_number) && (
                      <Text style={sa.cardMeta} numberOfLines={1}>
                        {[t.business_name, t.order_number].filter(Boolean).join(' · ')}
                      </Text>
                    )}
                  </TouchableOpacity>
                );
              })
            )}
          </>
        )}
      </ScrollView>

      {/* The calendar the rest of the app already uses. */}
      <SorterCalendar
        visible={picking !== null}
        value={picking === 'to' ? to : from}
        maxDate={todayIST()}
        title={picking === 'to' ? 'To date' : 'From date'}
        onSelect={(key) => {
          if (picking === 'to') {
            setTo(key);
          } else {
            setFrom(key);
            /*
             * Moving From past To would leave a range that runs backwards
             * and shows nothing. Carrying To with it keeps the common case
             * -- one day -- working with a single tap.
             */
            if (key > to) setTo(key);
          }
          setPicking(null);
        }}
        onClose={() => setPicking(null)}
      />
    </SafeAreaView>
  );
}

const local = StyleSheet.create({
  dateText: { flex: 1, fontWeight: '700' },
  todayPill: {
    paddingHorizontal: SPACING.xs,
    paddingVertical: 2,
    borderRadius: BORDER_RADIUS.full,
    backgroundColor: COLORS.Background,
    marginRight: SPACING.xs,
  },
  todayPillText: {
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.5,
    color: COLORS.Primary,
  },
  summary: {
    marginTop: SPACING.md,
    marginBottom: SPACING.xs,
    gap: SPACING.xs,
  },
  summaryTotal: {
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: TYPOGRAPHY.sizes.lg,
    fontWeight: '800',
    color: COLORS.TextPrimary,
  },
  countRow: { flexDirection: 'row', flexWrap: 'wrap', gap: SPACING.xs },
  countPill: {
    paddingHorizontal: SPACING.sm,
    paddingVertical: 4,
    borderRadius: BORDER_RADIUS.full,
  },
  countPillText: {
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: 11,
    fontWeight: '800',
  },
  cardTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: SPACING.sm,
    marginBottom: 2,
  },
  statusPill: {
    paddingHorizontal: SPACING.sm,
    paddingVertical: 3,
    borderRadius: BORDER_RADIUS.full,
  },
  statusPillText: {
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: 11,
    fontWeight: '800',
  },
});
