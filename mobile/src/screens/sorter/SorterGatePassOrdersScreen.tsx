import React, { useCallback, useState } from 'react';
import {
  View, Text, ScrollView, TouchableOpacity, ActivityIndicator, StyleSheet,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { COLORS, SPACING, BORDER_RADIUS } from '../../constants/theme';
import { sa } from '../superadmin/styles';
import SorterCalendar from '../../components/sorter/SorterCalendar';
import { todayIST, formatLongDateIST } from '../../utils/istDates';
import sorterApi, { SorterGatePassOrders } from '../../services/sorterApi';
import { extractErrorMessage } from '../../services/api';
import ReportPdfActions from '../superadmin/ReportPdfActions';
import ReportExcelButton from '../superadmin/ReportExcelButton';

/**
 * GATE PASS — the Sorter's, by date.
 *
 * Opens on the date filter. Once a date is chosen, every business order
 * placed that day is listed, one line per order item:
 *
 *   Opening Quantity    what the business ordered on that line
 *   Processed Quantity  what has been processed and sent out for that same
 *                       order and item so far
 *   Balanced Quantity   Opening − Processed
 *
 * Read-only: the figures come from the existing order and dispatch records
 * on the server (`/api/sorter/gate-pass/orders`); nothing is changed.
 *
 * Generate PDF and Generate Excel, under the table, give the same date's
 * table as files — the same options as the KG reports.
 */
export default function SorterGatePassOrdersScreen({ navigation }: any) {
  const [date, setDate] = useState<string | null>(null);
  // The date filter is the first thing shown.
  const [picking, setPicking] = useState(true);
  const [report, setReport] = useState<SorterGatePassOrders | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async (forDate: string) => {
    setLoading(true);
    setError('');
    try {
      setReport(await sorterApi.getGatePassOrders(forDate));
    } catch (e: any) {
      setError(extractErrorMessage(e, 'Could not load the orders for that date.'));
      // Cleared, so old figures are never read as the new date's.
      setReport(null);
    } finally {
      setLoading(false);
    }
  }, []);

  const choose = (key: string) => {
    setPicking(false);
    setDate(key);
    void load(key);
  };

  return (
    <SafeAreaView style={sa.container} edges={['top']}>
      <View style={sa.header}>
        <TouchableOpacity
          style={sa.iconBtn}
          onPress={() => navigation.goBack()}
          accessibilityLabel="Back"
        >
          <Ionicons name="arrow-back" size={22} color={COLORS.TextPrimary} />
        </TouchableOpacity>
        <Text style={[sa.headerTitle, sa.flex]}>Gate Pass</Text>
      </View>

      <ScrollView contentContainerStyle={sa.scroll}>
        {/* ---- THE DATE FILTER ---- */}
        <Text style={sa.label}>DATE <Text style={sa.required}>*</Text></Text>
        <TouchableOpacity
          style={styles.select}
          onPress={() => setPicking(true)}
          accessibilityRole="button"
          accessibilityLabel={date ? `Date: ${formatLongDateIST(date)}` : 'Choose a date'}
        >
          <Ionicons name="calendar-outline" size={18} color={COLORS.Primary} />
          <Text style={[styles.selectText, !date && { color: COLORS.TextSecondary }]} numberOfLines={1}>
            {date ? formatLongDateIST(date) : 'Choose a date'}
          </Text>
          <Ionicons name="chevron-down" size={16} color={COLORS.TextSecondary} />
        </TouchableOpacity>

        {/* ---- THE ORDERS ---- */}
        {!date ? (
          <Text style={[sa.cardMeta, { marginTop: SPACING.lg }]}>
            Choose a date to see that day's business orders.
          </Text>
        ) : loading ? (
          <ActivityIndicator style={{ marginTop: SPACING.xl }} color={COLORS.Primary} />
        ) : error ? (
          <>
            <View style={[sa.errorBox, { marginTop: SPACING.md }]}>
              <Text style={sa.errorText}>{error}</Text>
            </View>
            <TouchableOpacity style={sa.buttonGhost} onPress={() => void load(date)}>
              <Text style={sa.buttonGhostText}>Try again</Text>
            </TouchableOpacity>
          </>
        ) : !report ? null : report.rows.length === 0 ? (
          <Text style={[sa.cardMeta, { marginTop: SPACING.lg }]}>
            No business orders were placed on {formatLongDateIST(date)}.
          </Text>
        ) : (
          <>
            <Text style={[sa.cardMeta, { marginTop: SPACING.md }]}>
              {report.order_count} order{report.order_count === 1 ? '' : 's'} ·{' '}
              {report.rows.length} item line{report.rows.length === 1 ? '' : 's'} on {report.date_label}
            </Text>

            {/* Scrolled sideways rather than squeezed: seven columns do not
                fit a phone, and shrinking them makes the figures unreadable. */}
            <ScrollView horizontal showsHorizontalScrollIndicator style={{ marginTop: SPACING.sm }}>
              <View style={styles.table}>
                <View style={[styles.row, styles.headRow]}>
                  <Text style={[styles.cell, styles.sr, styles.headText]}>Sr. No.</Text>
                  <Text style={[styles.cell, styles.est, styles.headText]}>Establishment Name</Text>
                  <Text style={[styles.cell, styles.ord, styles.headText]}>Order Number</Text>
                  <Text style={[styles.cell, styles.item, styles.headText]}>Item Name</Text>
                  <Text style={[styles.cell, styles.num, styles.headText]}>Opening Quantity</Text>
                  <Text style={[styles.cell, styles.num, styles.headText]}>Processed Quantity</Text>
                  <Text style={[styles.cell, styles.num, styles.headText]}>Balanced Quantity</Text>
                </View>

                {report.rows.map((r) => (
                  <View key={r.order_item_id} style={styles.row}>
                    <Text style={[styles.cell, styles.sr]}>{r.sr_no}</Text>
                    <Text style={[styles.cell, styles.est]}>{r.establishment_name}</Text>
                    <Text style={[styles.cell, styles.ord]}>{r.order_number}</Text>
                    <Text style={[styles.cell, styles.item]}>{r.item_name}</Text>
                    <Text style={[styles.cell, styles.num]}>{r.opening_quantity}</Text>
                    <Text style={[styles.cell, styles.num]}>{r.processed_quantity}</Text>
                    <Text
                      style={[
                        styles.cell, styles.num, styles.strong,
                        r.balanced_quantity > 0 && { color: COLORS.Warning },
                      ]}
                    >
                      {r.balanced_quantity}
                    </Text>
                  </View>
                ))}

                <View style={[styles.row, styles.totalRow]}>
                  <Text style={[styles.cell, styles.sr, styles.headText]} />
                  <Text style={[styles.cell, styles.est, styles.headText]}>Total</Text>
                  <Text style={[styles.cell, styles.ord, styles.headText]} />
                  <Text style={[styles.cell, styles.item, styles.headText]} />
                  <Text style={[styles.cell, styles.num, styles.headText]}>
                    {report.totals.opening_quantity}
                  </Text>
                  <Text style={[styles.cell, styles.num, styles.headText]}>
                    {report.totals.processed_quantity}
                  </Text>
                  <Text style={[styles.cell, styles.num, styles.headText]}>
                    {report.totals.balanced_quantity}
                  </Text>
                </View>
              </View>
            </ScrollView>

            {/* The same date's table as a PDF and as Excel — the same
                options as the KG reports. */}
            <View style={{ marginTop: SPACING.md }}>
              <ReportPdfActions
                url={sorterApi.gatePassOrdersFileUrl('pdf', date)}
                fileName={`GatePass_${report.date_label}.pdf`}
                title={`Gate Pass ${report.date_label}`}
              />
              <ReportExcelButton
                url={sorterApi.gatePassOrdersFileUrl('xlsx', date)}
                fileName={`GatePass_${report.date_label}.xlsx`}
                title={`Gate Pass ${report.date_label}`}
              />
            </View>
          </>
        )}
      </ScrollView>

      {/* A gate pass records what happened, so it cannot be dated ahead. */}
      <SorterCalendar
        visible={picking}
        value={date}
        maxDate={todayIST()}
        title="Gate Pass date"
        onSelect={choose}
        onClose={() => setPicking(false)}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  select: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: 46,
    paddingHorizontal: SPACING.sm,
    borderWidth: 1,
    borderColor: COLORS.Border,
    borderRadius: BORDER_RADIUS.sm,
    backgroundColor: COLORS.Surface,
  },
  selectText: { flex: 1, color: COLORS.TextPrimary },

  /* Fixed widths, because the table scrolls sideways: a column of numbers
     has to stay put to be read down. Column lines keep the rows apart. */
  table: { borderWidth: 1, borderColor: COLORS.Border, borderRadius: BORDER_RADIUS.sm, overflow: 'hidden' },
  row: {
    flexDirection: 'row',
    alignItems: 'stretch',
    borderBottomWidth: 1,
    borderBottomColor: COLORS.Border,
    backgroundColor: COLORS.Surface,
  },
  headRow: { backgroundColor: COLORS.Primary },
  totalRow: { backgroundColor: COLORS.Primary, borderBottomWidth: 0 },
  cell: {
    paddingVertical: 8,
    paddingHorizontal: 6,
    fontSize: 12,
    color: COLORS.TextPrimary,
    borderRightWidth: 1,
    borderRightColor: COLORS.Border,
  },
  headText: { color: COLORS.Surface, fontWeight: '700', fontSize: 11 },
  sr: { width: 48, textAlign: 'center' },
  est: { width: 150 },
  ord: { width: 120 },
  item: { width: 150 },
  num: { width: 84, textAlign: 'right' },
  strong: { fontWeight: '700' },
});
