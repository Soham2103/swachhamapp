import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  FlatList,
  ActivityIndicator,
  RefreshControl,
  Alert,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { COLORS, SPACING, TYPOGRAPHY, BORDER_RADIUS, SHADOWS } from '../../constants/theme';
import sorterApi, { SorterOrderSummary, SorterStage } from '../../services/sorterApi';
import { extractErrorMessage } from '../../services/api';
import { formatWeightKg, formatDateTime } from '../../utils/businessOrderPdf';
import { formatLongDate, previousDayKey, todayKey } from '../../utils/sorterDates';
import SorterCalendar from '../../components/sorter/SorterCalendar';
import { STAGE_META } from './sorterStageMeta';

/**
 * The Sorter requests page.
 *
 * One screen serves both entry points on the Sorter home, told apart by the
 * `mode` route param:
 *
 *   today    — the current business day, resolved and filtered on the server
 *   previous — a past day the sorter picks from the calendar
 *
 * Both read the existing /api/sorter/orders endpoint and its existing date
 * filter, so there is no second source of request data.
 */

export type SorterRequestsMode = 'today' | 'previous';

const FILTERS: Array<{ key: SorterStage | 'all'; label: string }> = [
  { key: 'all', label: 'All' },
  { key: 'confirmed', label: 'New' },
  { key: 'accepted', label: 'Accepted' },
  { key: 'ready', label: 'Ready' },
];

export default function SorterRequestsScreen({ route, navigation }: any) {
  const mode: SorterRequestsMode = route?.params?.mode === 'previous' ? 'previous' : 'today';
  const isToday = mode === 'today';

  const [orders, setOrders] = useState<SorterOrderSummary[]>([]);
  const [filter, setFilter] = useState<SorterStage | 'all'>('all');
  const [isLoading, setIsLoading] = useState(isToday);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState('');

  /**
   * The day currently on screen, YYYY-MM-DD.
   *
   * In today mode it starts from this device's clock — never a hardcoded date —
   * and is replaced by the `business_date` the server reports, which is derived
   * from the configured business timezone. That is what keeps an order placed
   * just after midnight IST from being filed under the previous UTC day.
   */
  const [shownDate, setShownDate] = useState<string | null>(isToday ? todayKey() : null);
  /** The past day the sorter picked. Only used in previous mode. */
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  /*
   * THE OPTIONAL DATE RANGE on Previous Requests.
   *
   * Both null is the screen exactly as it was: one day, picked from the
   * calendar. Setting either end switches to a span, and clearing them puts
   * the single-day view back -- which is what "unchanged when no range is
   * selected" has to mean to be worth anything.
   *
   * Held separately from `selectedDate` rather than overloading it, so
   * leaving the range does not have to reconstruct the day that was showing
   * before it.
   */
  const [rangeFrom, setRangeFrom] = useState<string | null>(null);
  const [rangeTo, setRangeTo] = useState<string | null>(null);
  /** Which field the calendar is open for: the single day, or an end. */
  const [pickingFor, setPickingFor] = useState<'day' | 'from' | 'to'>('day');
  // Previous Requests opens straight onto the calendar: picking a day is the
  // first thing the sorter has to do here.
  const [isCalendarOpen, setIsCalendarOpen] = useState(!isToday);

  /** Previous Requests stops at yesterday; today has its own page. */
  const maxSelectableDate = useMemo(() => previousDayKey(todayKey()), []);

  /**
   * One fetch for both modes.
   *
   * `scope=today` lets the server decide which day today is; a past day goes
   * as `date=YYYY-MM-DD`. Either way the filtering happens in SQL, so the
   * screen never pulls the whole history down to sift it here.
   */
  const load = useCallback(
    async (
      dateKey?: string | null,
      silent = false,
      range?: { from: string | null; to: string | null }
    ) => {
      const hasRange = Boolean(range && (range.from || range.to));
      if (!isToday && !dateKey && !hasRange) return;
      try {
        setError('');
        // A silent load keeps the current list on screen — used by
        // pull-to-refresh and by the reload that runs on returning here.
        if (!silent) setIsLoading(true);
        /*
         * A RANGE WINS OVER THE SINGLE DAY on this screen, and `today` wins
         * over both -- the server applies the same precedence, so the two
         * cannot disagree about which day the shop floor is looking at.
         */
        const response = await sorterApi.getOrders(
          undefined,
          isToday
            ? { today: true }
            : hasRange
              ? { from: range?.from || undefined, to: range?.to || undefined }
              : { date: dateKey as string }
        );
        // An empty array is a normal answer, not a failure.
        setOrders(response.data?.orders || []);
        // A range has no single day to show; the header states the span
        // instead, so this is left as whatever it was.
        if (!hasRange) {
          setShownDate(response.data?.business_date || dateKey || todayKey());
        }
      } catch (err: any) {
        setOrders([]);
        if (!isToday && dateKey) setShownDate(dateKey);
        setError(extractErrorMessage(err, 'Failed to load requests'));
      } finally {
        setIsLoading(false);
        setIsRefreshing(false);
      }
    },
    [isToday]
  );

  /** The day a reload should ask for: null in today mode, the picked day otherwise. */
  const activeDate = isToday ? null : selectedDate;

  useEffect(() => {
    // Coming back from the order details screen refreshes in place, so a
    // just-accepted order returns with its new status and the list never
    // flashes an empty state. Keyed off an actual blur, so the fetch below
    // is not immediately repeated when the screen first opens.
    const leftScreen = { current: false };
    const offBlur = navigation.addListener('blur', () => {
      leftScreen.current = true;
    });
    const offFocus = navigation.addListener('focus', () => {
      if (!leftScreen.current) return;
      leftScreen.current = false;
      if (isToday || selectedDate || rangeFrom || rangeTo) {
        load(selectedDate, true, { from: rangeFrom, to: rangeTo });
      }
    });

    // Today loads straight away; a past day only loads once one is picked,
    // and a range loads as soon as either end is set.
    if (isToday || selectedDate || rangeFrom || rangeTo) {
      load(selectedDate, false, { from: rangeFrom, to: rangeTo });
    }

    return () => {
      offBlur();
      offFocus();
    };
  }, [navigation, load, isToday, selectedDate, rangeFrom, rangeTo]);

  /** Choosing a day is all it takes — the effect above fetches it. */
  const onPickDate = (dateKey: string) => {
    setIsCalendarOpen(false);
    /*
     * FROM MAY NOT BE LATER THAN TO. A choice that would reverse the range is
     * refused with a message and nothing changes, so the list never shows a
     * span the sorter did not ask for. The server refuses it as well.
     */
    if (pickingFor === 'from') {
      if (rangeTo && dateKey > rangeTo) {
        Alert.alert('Invalid date range', 'From Date cannot be later than To Date.');
        return;
      }
      setRangeFrom(dateKey);
    } else if (pickingFor === 'to') {
      if (rangeFrom && dateKey < rangeFrom) {
        Alert.alert('Invalid date range', 'To Date cannot be earlier than From Date.');
        return;
      }
      setRangeTo(dateKey);
    } else {
      setSelectedDate(dateKey);
      // Picking a single day means "show me this day": leave the range, or
      // the list would keep showing the span and ignore the choice.
      setRangeFrom(null);
      setRangeTo(null);
    }
  };

  /** Back to one day, with the single-day view exactly as it was. */
  const clearRange = () => {
    setRangeFrom(null);
    setRangeTo(null);
  };

  const retry = () =>
    load(activeDate, false, { from: rangeFrom, to: rangeTo });

  /** The stage chips narrow whatever day is on screen. */
  const visibleOrders = useMemo(
    () => (filter === 'all' ? orders : orders.filter((order) => order.stage === filter)),
    [orders, filter]
  );

  /** True once there is a day — or a span — to show results for. */
  const hasRange = Boolean(rangeFrom || rangeTo);
  const hasDate = isToday || Boolean(selectedDate) || hasRange;

  const listHeader = (
    <View>
      {isToday ? (
        <View style={styles.dateBlock}>
          <Text style={styles.dateEyebrow}>Today</Text>
          <Text style={styles.dateValue}>{shownDate ? formatLongDate(shownDate) : ''}</Text>
        </View>
      ) : (
        <View style={styles.dateBlock}>
          <Text style={styles.dateEyebrow}>Select Date</Text>
          <TouchableOpacity
            style={styles.datePickerButton}
            onPress={() => { setPickingFor('day'); setIsCalendarOpen(true); }}
            activeOpacity={0.85}
            accessibilityRole="button"
            accessibilityLabel="Choose a date"
          >
            <Ionicons name="calendar-outline" size={22} color={COLORS.Primary} />
            <Text style={styles.datePickerText} numberOfLines={1}>
              {selectedDate ? formatLongDate(selectedDate) : 'Select Date'}
            </Text>
            <Ionicons name="chevron-down" size={20} color={COLORS.TextSecondary} />
          </TouchableOpacity>

          {/*
            * THE RANGE, UNDER THE SINGLE DAY RATHER THAN INSTEAD OF IT.
            *
            * Both ends empty and this screen behaves exactly as before.
            * Setting either one switches to the span and the single-day
            * button above stops driving the list -- which is why Clear is
            * offered the moment a range exists, so there is always a way
            * back to the view the sorter knows.
            */}
          <Text style={[styles.dateEyebrow, { marginTop: SPACING.md }]}>
            Or a date range
          </Text>
          <View style={styles.rangeRow}>
            <TouchableOpacity
              style={[styles.rangeButton, rangeFrom && styles.rangeButtonSet]}
              onPress={() => { setPickingFor('from'); setIsCalendarOpen(true); }}
              activeOpacity={0.85}
              accessibilityRole="button"
              accessibilityLabel={rangeFrom ? `From ${formatLongDate(rangeFrom)}` : 'From date'}
            >
              <Text style={styles.rangeLabel}>FROM</Text>
              <Text style={styles.rangeValue} numberOfLines={1}>
                {rangeFrom ? formatLongDate(rangeFrom) : 'Any'}
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.rangeButton, rangeTo && styles.rangeButtonSet]}
              onPress={() => { setPickingFor('to'); setIsCalendarOpen(true); }}
              activeOpacity={0.85}
              accessibilityRole="button"
              accessibilityLabel={rangeTo ? `To ${formatLongDate(rangeTo)}` : 'To date'}
            >
              <Text style={styles.rangeLabel}>TO</Text>
              <Text style={styles.rangeValue} numberOfLines={1}>
                {rangeTo ? formatLongDate(rangeTo) : 'Any'}
              </Text>
            </TouchableOpacity>
          </View>

          {hasRange ? (
            <TouchableOpacity
              style={styles.rangeClear}
              onPress={clearRange}
              accessibilityRole="button"
              accessibilityLabel="Clear the date range"
            >
              <Ionicons name="close-circle-outline" size={16} color={COLORS.Primary} />
              <Text style={styles.rangeClearText}>
                Clear range — both dates included
              </Text>
            </TouchableOpacity>
          ) : null}
        </View>
      )}

      {hasDate && !isLoading ? (
        <>
          <View style={styles.filterRow}>
            {FILTERS.map((option) => {
              const active = filter === option.key;
              return (
                <TouchableOpacity
                  key={option.key}
                  style={[styles.filterChip, active && styles.filterChipActive]}
                  onPress={() => setFilter(option.key)}
                  activeOpacity={0.85}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                >
                  <Text style={[styles.filterText, active && styles.filterTextActive]}>
                    {option.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>

          <Text style={styles.sectionTitle}>
            {hasRange
              ? `REQUESTS FROM ${(rangeFrom ? formatLongDate(rangeFrom) : 'ANY').toUpperCase()} TO ${(rangeTo ? formatLongDate(rangeTo) : 'ANY').toUpperCase()}`
              : shownDate
                ? `REQUESTS FOR ${formatLongDate(shownDate).toUpperCase()}`
                : 'REQUESTS'}
            {visibleOrders.length ? `  (${visibleOrders.length})` : ''}
          </Text>
        </>
      ) : null}

      {error ? (
        <View style={styles.errorBlock}>
          <Ionicons name="cloud-offline-outline" size={22} color={COLORS.Error} />
          <Text style={styles.errorText}>{error}</Text>
          <TouchableOpacity style={styles.retryButton} onPress={retry} activeOpacity={0.85}>
            <Ionicons name="refresh" size={18} color={COLORS.Surface} />
            <Text style={styles.retryText}>RETRY</Text>
          </TouchableOpacity>
        </View>
      ) : null}
    </View>
  );

  /** The queue card, unchanged from the design the dashboard used before. */
  const renderOrder = ({ item }: { item: SorterOrderSummary }) => {
    const meta = item.stage ? STAGE_META[item.stage] : null;
    const { date, time } = formatDateTime(item.created_at);

    return (
      <View style={styles.orderCard}>
        <View style={styles.orderTop}>
          {/* NO "#" PREFIX. Every order number already carries one of its
              own -- SWH#07102026000012 -- so the prefix rendered "##". The
              number itself is untouched. */}
          <Text style={styles.orderNumber}>{item.order_number}</Text>
          {meta ? (
            <View style={[styles.statusPill, { backgroundColor: meta.color }]}>
              <Text style={styles.statusText}>{meta.label}</Text>
            </View>
          ) : null}
        </View>

        <Text style={styles.customer}>{item.customer_name}</Text>
        <Text style={styles.meta}>
          {date} {time}
        </Text>
        <Text style={styles.meta}>
          {item.item_count} item{item.item_count === 1 ? '' : 's'} · {item.total_quantity} pcs ·{' '}
          {formatWeightKg(item.total_weight_kg)}
        </Text>

        {(item.pending_quantity ?? 0) > 0 ? (
          <View style={styles.pendingBadge}>
            <Ionicons name="time-outline" size={16} color="#8A5200" />
            <Text style={styles.pendingBadgeText}>
              {item.pending_quantity} piece{item.pending_quantity === 1 ? '' : 's'} pending
            </Text>
          </View>
        ) : null}

        {item.defect_count > 0 ? (
          <View style={styles.defectBadge}>
            <Ionicons name="warning" size={16} color={COLORS.Error} />
            <Text style={styles.defectBadgeText}>
              Defect Reported
              {item.defect_count > 1 ? ` (${item.defect_count})` : ''}
              {item.latest_defect_whatsapp_status === 'SENT'
                ? ' · WhatsApp sent'
                : item.latest_defect_whatsapp_status === 'FAILED'
                ? ' · WhatsApp failed'
                : ''}
            </Text>
          </View>
        ) : null}

        <TouchableOpacity
          style={styles.viewButton}
          onPress={() => navigation.navigate('SorterOrderDetailsScreen', { orderId: item.id })}
          activeOpacity={0.85}
        >
          <Ionicons name="open-outline" size={18} color={COLORS.Surface} />
          <Text style={styles.viewButtonText}>VIEW ORDER</Text>
        </TouchableOpacity>
      </View>
    );
  };

  const emptyState = () => {
    if (isLoading) {
      return (
        <View style={styles.emptyBlock}>
          <ActivityIndicator size="large" color={COLORS.Primary} />
          <Text style={styles.emptyText}>Loading requests...</Text>
        </View>
      );
    }
    if (error) return null;
    if (!hasDate) {
      return (
        <View style={styles.emptyBlock}>
          <Ionicons name="calendar-outline" size={44} color={COLORS.TextSecondary} />
          <Text style={styles.emptyText}>Select a date to see its requests</Text>
        </View>
      );
    }
    return (
      <View style={styles.emptyBlock}>
        <Ionicons name="document-outline" size={44} color={COLORS.TextSecondary} />
        <Text style={styles.emptyText}>
          {hasRange ? 'No requests found in this date range.' : 'No requests found for this date.'}
        </Text>
      </View>
    );
  };

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <View style={styles.header}>
        <TouchableOpacity
          style={styles.backButton}
          onPress={() => navigation.goBack()}
          accessibilityRole="button"
          accessibilityLabel="Back"
        >
          <Ionicons name="arrow-back" size={24} color={COLORS.PrimaryDark} />
        </TouchableOpacity>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={styles.headerTitle}>Requests</Text>
          <Text style={styles.headerSubtitle} numberOfLines={1}>
            {isToday ? "Today's Requests" : 'Previous Requests'}
          </Text>
        </View>
        {!isToday ? (
          <TouchableOpacity
            style={styles.headerAction}
            onPress={() => { setPickingFor('day'); setIsCalendarOpen(true); }}
            accessibilityRole="button"
            accessibilityLabel="Open calendar"
          >
            <Ionicons name="calendar" size={22} color={COLORS.Primary} />
          </TouchableOpacity>
        ) : null}
      </View>

      <FlatList
        data={isLoading ? [] : visibleOrders}
        keyExtractor={(item) => item.id}
        renderItem={renderOrder}
        ListHeaderComponent={listHeader}
        ListEmptyComponent={emptyState}
        contentContainerStyle={styles.listContent}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            refreshing={isRefreshing}
            onRefresh={() => {
              if (!hasDate) return;
              setIsRefreshing(true);
              // Keep the range on refresh, or a pull would drop back to the
              // single day (or do nothing when no single day was picked).
              load(activeDate, true, { from: rangeFrom, to: rangeTo });
            }}
            colors={[COLORS.Primary]}
            tintColor={COLORS.Primary}
          />
        }
      />

      {/* Past days only: today has its own page, so the calendar stops at yesterday. */}
      {!isToday ? (
        <SorterCalendar
          visible={isCalendarOpen}
          value={
            pickingFor === 'from' ? rangeFrom
              : pickingFor === 'to' ? rangeTo
                : selectedDate
          }
          // The single day stops at yesterday (today has its own page); a
          // range may run up to and including today.
          maxDate={pickingFor === 'day' ? maxSelectableDate : todayKey()}
          title={
            pickingFor === 'from' ? 'From date'
              : pickingFor === 'to' ? 'To date'
                : 'Select Date'
          }
          onSelect={onPickDate}
          onClose={() => setIsCalendarOpen(false)}
        />
      ) : null}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.Background },
  /* The range pair, sharing the row evenly so neither end looks like the
     primary one — they are both halves of one filter. */
  rangeRow: { flexDirection: 'row', gap: SPACING.sm, marginTop: SPACING.xs },
  rangeButton: {
    flex: 1,
    minHeight: 52,
    justifyContent: 'center',
    paddingHorizontal: SPACING.sm,
    borderRadius: BORDER_RADIUS.md,
    borderWidth: 1,
    borderColor: COLORS.Border,
    backgroundColor: COLORS.Surface,
  },
  /* Tinted once set, so an active filter is visible without reading it. */
  rangeButtonSet: { borderColor: COLORS.Primary },
  rangeLabel: {
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: 10,
    fontWeight: '700',
    color: COLORS.TextSecondary,
    letterSpacing: 0.6,
  },
  rangeValue: {
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: TYPOGRAPHY.sizes.sm,
    color: COLORS.TextPrimary,
    marginTop: 2,
  },
  rangeClear: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: SPACING.xs,
    paddingVertical: 4,
  },
  rangeClearText: {
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: TYPOGRAPHY.sizes.sm,
    color: COLORS.Primary,
  },

  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.sm,
    backgroundColor: COLORS.Surface,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.Border,
  },
  backButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: COLORS.Background,
  },
  headerAction: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: COLORS.Background,
  },
  headerTitle: {
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: TYPOGRAPHY.sizes.lg,
    fontWeight: 'bold',
    color: COLORS.PrimaryDark,
  },
  headerSubtitle: {
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: TYPOGRAPHY.sizes.xs,
    color: COLORS.TextSecondary,
  },

  listContent: { padding: SPACING.md, paddingBottom: SPACING.xxl },

  // ---- The day on screen ----
  dateBlock: { marginBottom: SPACING.md },
  dateEyebrow: {
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: TYPOGRAPHY.sizes.sm,
    fontWeight: '700',
    color: COLORS.TextSecondary,
    letterSpacing: 1,
    textTransform: 'uppercase',
    marginBottom: SPACING.xs,
  },
  dateValue: {
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: TYPOGRAPHY.sizes.xxl,
    fontWeight: '800',
    color: COLORS.PrimaryDark,
  },
  // Tall and full width: the main control on Previous Requests.
  datePickerButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
    minHeight: 56,
    paddingHorizontal: SPACING.md,
    borderRadius: BORDER_RADIUS.md,
    backgroundColor: COLORS.Surface,
    borderWidth: 1,
    borderColor: COLORS.Border,
    ...SHADOWS.light,
  },
  datePickerText: {
    flex: 1,
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: TYPOGRAPHY.sizes.base,
    fontWeight: '600',
    color: COLORS.TextPrimary,
  },

  filterRow: { flexDirection: 'row', gap: SPACING.xs, marginBottom: SPACING.md },
  filterChip: {
    flex: 1,
    height: 42,
    borderRadius: BORDER_RADIUS.md,
    borderWidth: 1.5,
    borderColor: COLORS.Border,
    backgroundColor: COLORS.Surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  filterChipActive: { backgroundColor: COLORS.Primary, borderColor: COLORS.PrimaryDark },
  filterText: {
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: TYPOGRAPHY.sizes.sm,
    fontWeight: '600',
    color: COLORS.TextPrimary,
  },
  filterTextActive: { color: COLORS.Surface, fontWeight: '800' },

  sectionTitle: {
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: TYPOGRAPHY.sizes.base,
    fontWeight: 'bold',
    color: COLORS.TextPrimary,
    letterSpacing: 1,
    marginBottom: SPACING.sm,
  },

  // ---- Request card ----
  orderCard: {
    backgroundColor: COLORS.Surface,
    borderRadius: BORDER_RADIUS.lg,
    padding: SPACING.md,
    marginBottom: SPACING.md,
    borderWidth: 1,
    borderColor: COLORS.Border,
    ...SHADOWS.light,
  },
  orderTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: SPACING.sm,
    marginBottom: SPACING.xs,
  },
  orderNumber: {
    flex: 1,
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: TYPOGRAPHY.sizes.lg,
    fontWeight: '800',
    color: COLORS.PrimaryDark,
  },
  statusPill: {
    borderRadius: BORDER_RADIUS.full,
    paddingHorizontal: SPACING.md,
    paddingVertical: 5,
  },
  statusText: {
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: 11,
    fontWeight: '800',
    color: COLORS.Surface,
    letterSpacing: 0.5,
  },
  customer: {
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: TYPOGRAPHY.sizes.base,
    fontWeight: '700',
    color: COLORS.TextPrimary,
  },
  meta: {
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: TYPOGRAPHY.sizes.sm,
    color: COLORS.TextSecondary,
    marginTop: 2,
  },
  defectBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.xs,
    alignSelf: 'flex-start',
    marginTop: SPACING.xs,
    paddingVertical: 4,
    paddingHorizontal: SPACING.sm,
    borderRadius: BORDER_RADIUS.sm,
    backgroundColor: '#FDECEC',
  },
  pendingBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.xs,
    alignSelf: 'flex-start',
    marginTop: SPACING.xs,
    paddingVertical: 4,
    paddingHorizontal: SPACING.sm,
    borderRadius: BORDER_RADIUS.sm,
    backgroundColor: '#FFF4E0',
  },
  pendingBadgeText: {
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: TYPOGRAPHY.sizes.sm,
    fontWeight: '700',
    color: '#8A5200',
  },
  defectBadgeText: {
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: TYPOGRAPHY.sizes.sm,
    fontWeight: '700',
    color: COLORS.Error,
  },
  viewButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: SPACING.xs,
    height: 50,
    borderRadius: BORDER_RADIUS.md,
    backgroundColor: COLORS.Primary,
    marginTop: SPACING.md,
  },
  viewButtonText: {
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: TYPOGRAPHY.sizes.base,
    fontWeight: '800',
    color: COLORS.Surface,
    letterSpacing: 0.5,
  },

  // ---- States ----
  emptyBlock: { alignItems: 'center', paddingVertical: SPACING.xxl, gap: SPACING.sm },
  emptyText: {
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: TYPOGRAPHY.sizes.base,
    color: COLORS.TextSecondary,
    textAlign: 'center',
  },
  errorBlock: {
    alignItems: 'center',
    gap: SPACING.sm,
    padding: SPACING.md,
    marginBottom: SPACING.md,
    borderRadius: BORDER_RADIUS.md,
    backgroundColor: '#FDECEC',
  },
  errorText: {
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: TYPOGRAPHY.sizes.sm,
    color: COLORS.Error,
    textAlign: 'center',
  },
  retryButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: SPACING.xs,
    minHeight: 44,
    paddingHorizontal: SPACING.lg,
    borderRadius: BORDER_RADIUS.md,
    backgroundColor: COLORS.Primary,
  },
  retryText: {
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: TYPOGRAPHY.sizes.sm,
    fontWeight: '800',
    color: COLORS.Surface,
    letterSpacing: 0.5,
  },
});
