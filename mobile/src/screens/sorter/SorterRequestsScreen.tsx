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
import { formatLongDate, todayKey } from '../../utils/sorterDates';
import SorterCalendar from '../../components/sorter/SorterCalendar';
import { STAGE_META } from './sorterStageMeta';

/**
 * The Sorter requests page.
 *
 * One screen serves both entry points on the Sorter home, told apart by the
 * `mode` route param:
 *
 *   today    — the current business day, resolved and filtered on the server
 *   previous — a From Date / To Date range the sorter picks (both days
 *              included), listing every order placed in it, whatever its
 *              status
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
  /*
   * THE DATE RANGE on Previous Requests — the only date control there.
   *
   * There is no single-day picker any more: the sorter picks a From Date and
   * a To Date, and every order placed in that span (both days included) is
   * listed, whatever its status. Nothing loads until both ends are set.
   */
  const [rangeFrom, setRangeFrom] = useState<string | null>(null);
  const [rangeTo, setRangeTo] = useState<string | null>(null);
  /** Which end the calendar is open for. */
  const [pickingFor, setPickingFor] = useState<'from' | 'to'>('from');
  // Previous Requests opens straight onto the calendar for the From Date:
  // picking the range is the first thing the sorter has to do here.
  const [isCalendarOpen, setIsCalendarOpen] = useState(!isToday);

  /**
   * One fetch for both modes.
   *
   * `scope=today` lets the server decide which day today is; a past day goes
   * as `date=YYYY-MM-DD`. Either way the filtering happens in SQL, so the
   * screen never pulls the whole history down to sift it here.
   */
  const load = useCallback(
    async (
      silent = false,
      range?: { from: string | null; to: string | null }
    ) => {
      // Previous Requests needs both ends of the range before it asks.
      const hasRange = Boolean(range?.from && range?.to);
      if (!isToday && !hasRange) return;
      try {
        setError('');
        // A silent load keeps the current list on screen — used by
        // pull-to-refresh and by the reload that runs on returning here.
        if (!silent) setIsLoading(true);
        /*
         * Today's Requests are unchanged. Previous Requests send the range
         * with `allStatuses`, so every order placed in it is listed — not
         * only the ones still in a Sorter stage.
         */
        const response = await sorterApi.getOrders(
          undefined,
          isToday
            ? { today: true }
            : {
                from: range?.from || undefined,
                to: range?.to || undefined,
                allStatuses: true,
                limit: 500,
              }
        );
        // An empty array is a normal answer, not a failure.
        setOrders(response.data?.orders || []);
        // A range has no single day to show; the header states the span.
        if (isToday) {
          setShownDate(response.data?.business_date || todayKey());
        }
      } catch (err: any) {
        setOrders([]);
        setError(extractErrorMessage(err, 'Failed to load requests'));
      } finally {
        setIsLoading(false);
        setIsRefreshing(false);
      }
    },
    [isToday]
  );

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
      if (isToday || (rangeFrom && rangeTo)) {
        load(true, { from: rangeFrom, to: rangeTo });
      }
    });

    // Today loads straight away; Previous Requests load once both the From
    // Date and the To Date are set.
    if (isToday || (rangeFrom && rangeTo)) {
      load(false, { from: rangeFrom, to: rangeTo });
    } else {
      setOrders([]);
    }

    return () => {
      offBlur();
      offFocus();
    };
  }, [navigation, load, isToday, rangeFrom, rangeTo]);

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
      // With no To Date yet, go straight on to picking it.
      if (!rangeTo) {
        setPickingFor('to');
        setIsCalendarOpen(true);
      }
    } else {
      if (rangeFrom && dateKey < rangeFrom) {
        Alert.alert('Invalid date range', 'To Date cannot be earlier than From Date.');
        return;
      }
      setRangeTo(dateKey);
      // With no From Date yet, go on to picking it.
      if (!rangeFrom) {
        setPickingFor('from');
        setIsCalendarOpen(true);
      }
    }
  };

  /** Empties both ends; the list waits for a new range. */
  const clearRange = () => {
    setRangeFrom(null);
    setRangeTo(null);
  };

  const retry = () => load(false, { from: rangeFrom, to: rangeTo });

  /** The stage chips narrow whatever day is on screen. */
  const visibleOrders = useMemo(
    () => (filter === 'all' ? orders : orders.filter((order) => order.stage === filter)),
    [orders, filter]
  );

  /** True once there is a day — or a complete range — to show results for. */
  const hasRange = Boolean(rangeFrom && rangeTo);
  const hasDate = isToday || hasRange;

  const listHeader = (
    <View>
      {isToday ? (
        <View style={styles.dateBlock}>
          <Text style={styles.dateEyebrow}>Today</Text>
          <Text style={styles.dateValue}>{shownDate ? formatLongDate(shownDate) : ''}</Text>
        </View>
      ) : (
        <View style={styles.dateBlock}>
          {/* THE RANGE — From Date and To Date, both days included. */}
          <Text style={styles.dateEyebrow}>Date range</Text>
          <View style={styles.rangeRow}>
            <TouchableOpacity
              style={[styles.rangeButton, rangeFrom && styles.rangeButtonSet]}
              onPress={() => { setPickingFor('from'); setIsCalendarOpen(true); }}
              activeOpacity={0.85}
              accessibilityRole="button"
              accessibilityLabel={rangeFrom ? `From ${formatLongDate(rangeFrom)}` : 'From date'}
            >
              <Text style={styles.rangeLabel}>FROM DATE</Text>
              <Text style={styles.rangeValue} numberOfLines={1}>
                {rangeFrom ? formatLongDate(rangeFrom) : 'Select'}
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.rangeButton, rangeTo && styles.rangeButtonSet]}
              onPress={() => { setPickingFor('to'); setIsCalendarOpen(true); }}
              activeOpacity={0.85}
              accessibilityRole="button"
              accessibilityLabel={rangeTo ? `To ${formatLongDate(rangeTo)}` : 'To date'}
            >
              <Text style={styles.rangeLabel}>TO DATE</Text>
              <Text style={styles.rangeValue} numberOfLines={1}>
                {rangeTo ? formatLongDate(rangeTo) : 'Select'}
              </Text>
            </TouchableOpacity>
          </View>

          {rangeFrom || rangeTo ? (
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
              ? `REQUESTS FROM ${formatLongDate(rangeFrom as string).toUpperCase()} TO ${formatLongDate(rangeTo as string).toUpperCase()}`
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
          ) : item.status ? (
            // Previous Requests list every status; one outside the Sorter's
            // own stages shows its plain status.
            <View style={[styles.statusPill, { backgroundColor: COLORS.TextSecondary }]}>
              <Text style={styles.statusText}>{item.status.replace(/_/g, ' ')}</Text>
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
          <Text style={styles.emptyText}>
            Select a From Date and a To Date to see the requests in that range
          </Text>
        </View>
      );
    }
    return (
      <View style={styles.emptyBlock}>
        <Ionicons name="document-outline" size={44} color={COLORS.TextSecondary} />
        <Text style={styles.emptyText}>
          {isToday ? 'No requests found for this date.' : 'No requests found in this date range.'}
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
            onPress={() => { setPickingFor(rangeFrom && !rangeTo ? 'to' : 'from'); setIsCalendarOpen(true); }}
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
              load(true, { from: rangeFrom, to: rangeTo });
            }}
            colors={[COLORS.Primary]}
            tintColor={COLORS.Primary}
          />
        }
      />

      {/* The range calendar; a range may run up to and including today. */}
      {!isToday ? (
        <SorterCalendar
          visible={isCalendarOpen}
          value={pickingFor === 'from' ? rangeFrom : rangeTo}
          maxDate={todayKey()}
          title={pickingFor === 'from' ? 'From Date' : 'To Date'}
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
