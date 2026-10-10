import React, { useCallback, useEffect, useState } from 'react';
import {
  View, Text, ScrollView, TouchableOpacity, ActivityIndicator, StyleSheet,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { COLORS, SPACING, BORDER_RADIUS } from '../../constants/theme';
import { sa } from './styles';
import SorterCalendar from '../../components/sorter/SorterCalendar';
import { todayIST, formatLongDateIST } from '../../utils/istDates';
import superAdminApi, { DailyReport, DailySegment } from '../../services/superAdminApi';
import { extractErrorMessage } from '../../services/api';
import ReportPdfActions from './ReportPdfActions';
import DailyReportWhatsAppCard from './DailyReportWhatsAppCard';

/**
 * Super Admin -> Reports -> DAILY REPORT.
 *
 * ONE DAY'S ORDERS, as a PDF, for one customer type:
 *
 *   Date | Establishment Name | Basic Amount | CGST | SGST
 *
 * A DATE AND THEN A TYPE, in that order on the screen because that is the
 * order the decision is made in: an Admin opens this knowing which day they
 * want and then asks it two questions about that day.
 *
 * WHY THE FIGURES ARE SHOWN BEFORE THE PDF IS BUILT. The same server report
 * fills both, so the totals here are the totals in the document — which means
 * an Admin can see that a day is empty, or that a number looks wrong, without
 * generating and opening a file to find out. It also makes the segment switch
 * answer immediately rather than after a download.
 *
 * NOT A SECOND PDF IMPLEMENTATION. View, Print, Save and Share come from
 * `ReportPdfActions`, the component every other report in this section uses,
 * which in turn calls the same `runPdfFileAction` as the Order Summary. There
 * is one PDF action sheet in the admin side and this is it.
 */

const SEGMENTS: Array<{ key: DailySegment; label: string; hint: string }> = [
  { key: 'B2B', label: 'B2B', hint: 'Registered establishments, with a GSTIN on file' },
  { key: 'B2C', label: 'B2C', hint: 'Everyone else, including orders from individuals' },
];

const money = (n: number) =>
  `₹${Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export default function SuperAdminDailyReportScreen({ navigation }: any) {
  /*
   * Today in IST is the default start and end date — the report an Admin opens
   * this screen for most days. Selecting a different start or end date creates a range.
   */
  const [from, setFrom] = useState<string>(todayIST());
  const [to, setTo] = useState<string>(todayIST());
  const [segment, setSegment] = useState<DailySegment>('B2B');
  const [report, setReport] = useState<DailyReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  /** Whether the calendar sheet is open for 'from' or 'to'. */
  const [picking, setPicking] = useState<'from' | 'to' | null>(null);

  const load = useCallback(async (fromDate: string, toDate: string, forSegment: DailySegment) => {
    setLoading(true);
    setError('');
    try {
      setReport(await superAdminApi.getDailyReport({ from: fromDate, to: toDate, segment: forSegment }));
    } catch (e: any) {
      setError(extractErrorMessage(e, 'Could not load report for that period.'));
      // Cleared rather than left behind: previous figures under an error
      // would read as current figures.
      setReport(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(from, to, segment); }, [from, to, segment, load]);

  const isSingleDay = from === to;
  /** `DailyReport_B2B_04-10-2026` or `DailyReport_B2B_01-10-2026_to_04-10-2026`. */
  const fileBase = isSingleDay
    ? `DailyReport_${segment}_${from.split('-').reverse().join('-')}`
    : `DailyReport_${segment}_${from.split('-').reverse().join('-')}_to_${to.split('-').reverse().join('-')}`;

  return (
    <SafeAreaView style={sa.container} edges={['top']}>
      <View style={sa.header}>
        <TouchableOpacity style={sa.iconBtn} onPress={() => navigation.goBack()}>
          <Ionicons name="arrow-back" size={22} color={COLORS.TextPrimary} />
        </TouchableOpacity>
        <Text style={[sa.headerTitle, sa.flex]}>Daily Report</Text>
      </View>

      <ScrollView contentContainerStyle={sa.scroll}>
        {/* ---- DATE RANGE ---- */}
        <Text style={sa.label}>DATE RANGE</Text>
        <View style={{ flexDirection: 'row', gap: SPACING.sm }}>
          <View style={sa.flex}>
            <Text style={[sa.cardMeta, { marginBottom: 4 }]}>FROM</Text>
            <TouchableOpacity
              style={styles.select}
              onPress={() => setPicking('from')}
              accessibilityRole="button"
              accessibilityLabel={`Report start date: ${formatLongDateIST(from)}`}
              accessibilityHint="Opens a calendar to choose the start date."
            >
              <Ionicons name="calendar-outline" size={18} color={COLORS.Primary} />
              <Text style={styles.selectText} numberOfLines={1}>{formatLongDateIST(from)}</Text>
              <Ionicons name="chevron-down" size={16} color={COLORS.TextSecondary} />
            </TouchableOpacity>
          </View>
          <View style={sa.flex}>
            <Text style={[sa.cardMeta, { marginBottom: 4 }]}>TO</Text>
            <TouchableOpacity
              style={styles.select}
              onPress={() => setPicking('to')}
              accessibilityRole="button"
              accessibilityLabel={`Report end date: ${formatLongDateIST(to)}`}
              accessibilityHint="Opens a calendar to choose the end date."
            >
              <Ionicons name="calendar-outline" size={18} color={COLORS.Primary} />
              <Text style={styles.selectText} numberOfLines={1}>{formatLongDateIST(to)}</Text>
              <Ionicons name="chevron-down" size={16} color={COLORS.TextSecondary} />
            </TouchableOpacity>
          </View>
        </View>

        {/* ---- THE TYPE ----
            Two options rather than a toggle with a default meaning, because
            the request is for two reports and an Admin should be able to see
            which one they are about to produce. */}
        <Text style={[sa.label, { marginTop: SPACING.lg }]}>REPORT</Text>
        <View style={sa.tabs}>
          {SEGMENTS.map((option) => {
            const on = option.key === segment;
            return (
              <TouchableOpacity
                key={option.key}
                style={[sa.tab, on && sa.tabActive]}
                onPress={() => setSegment(option.key)}
                accessibilityRole="radio"
                accessibilityState={{ selected: on }}
                accessibilityLabel={`${option.label}: ${option.hint}`}
              >
                <Text style={[sa.tabText, on && sa.tabTextActive]}>{option.label}</Text>
              </TouchableOpacity>
            );
          })}
        </View>
        <Text style={sa.cardMeta}>
          {SEGMENTS.find((s) => s.key === segment)?.hint}
        </Text>

        {/* ---- WHAT THE DOCUMENT WILL SAY ---- */}
        {loading ? (
          <ActivityIndicator style={{ marginTop: SPACING.xl }} color={COLORS.Primary} />
        ) : error ? (
          <>
            <View style={[sa.errorBox, { marginTop: SPACING.md }]}>
              <Text style={sa.errorText}>{error}</Text>
            </View>
            <TouchableOpacity style={sa.buttonGhost} onPress={() => void load(from, to, segment)}>
              <Text style={sa.buttonGhostText}>Try again</Text>
            </TouchableOpacity>
          </>
        ) : report ? (
          <>
            <View style={[sa.card, { marginTop: SPACING.md }]}>
              <Text style={sa.cardTitle}>
                {report.totals.order_count} {report.segment} order
                {report.totals.order_count === 1 ? '' : 's'}
                {!isSingleDay ? ` (${formatLongDateIST(from)} – ${formatLongDateIST(to)})` : ''}
              </Text>
              <View style={{ marginTop: SPACING.sm, gap: 4 }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                  <Text style={[sa.cardLine, { fontWeight: '700' }]}>Basic Amount</Text>
                  <Text style={[sa.cardLine, { fontWeight: '700' }]}>{money(report.totals.basic_amount)}</Text>
                </View>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                  <Text style={sa.cardMeta}>Discount</Text>
                  <Text style={[sa.cardMeta, { fontWeight: '600', color: COLORS.TextPrimary }]}>{money(report.totals.discount ?? 0)}</Text>
                </View>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                  <Text style={sa.cardMeta}>Taxable Amount</Text>
                  <Text style={[sa.cardMeta, { fontWeight: '600', color: COLORS.TextPrimary }]}>{money(report.totals.taxable_amount ?? report.totals.basic_amount)}</Text>
                </View>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                  <Text style={sa.cardMeta}>CGST</Text>
                  <Text style={[sa.cardMeta, { fontWeight: '600', color: COLORS.TextPrimary }]}>{money(report.totals.cgst)}</Text>
                </View>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                  <Text style={sa.cardMeta}>SGST</Text>
                  <Text style={[sa.cardMeta, { fontWeight: '600', color: COLORS.TextPrimary }]}>{money(report.totals.sgst)}</Text>
                </View>
                {report.totals.igst > 0 ? (
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                    <Text style={sa.cardMeta}>IGST</Text>
                    <Text style={[sa.cardMeta, { fontWeight: '600', color: COLORS.TextPrimary }]}>{money(report.totals.igst)}</Text>
                  </View>
                ) : null}
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                  <Text style={sa.cardMeta}>Round Off</Text>
                  <Text style={[sa.cardMeta, { fontWeight: '600', color: COLORS.TextPrimary }]}>{money(report.totals.round_off ?? 0)}</Text>
                </View>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                  <Text style={[sa.cardLine, { fontWeight: '700' }]}>Total (as billed)</Text>
                  <Text style={[sa.cardLine, { fontWeight: '700' }]}>{money(report.totals.total ?? 0)}</Text>
                </View>
              </View>
              <Text style={[sa.cardMeta, { marginTop: SPACING.xs }]}>
                Figures as on the invoices: discount taken off before GST at {report.gst_rate}%,
                total rounded as the invoice rounds it. Orders not invoiced yet have no discount.
              </Text>
            </View>

            {/* ---- THE FOUR ACTIONS ----
                Generate downloads the server's own rendering of the figures
                above; the sheet then offers View, Print, Save and Share on
                that one file. */}
            <View style={{ marginTop: SPACING.sm, gap: SPACING.sm }}>
              <ReportPdfActions
                url={superAdminApi.dailyReportPdfUrl({ from, to, segment })}
                fileName={`${fileBase}.pdf`}
                title={`Daily Report ${segment} ${isSingleDay ? from : `${from} to ${to}`}`}
                disabled={loading}
              />
              <Text style={sa.cardMeta}>The file is named {fileBase}.pdf.</Text>
            </View>

            {/* ---- WHERE THE SCHEDULED COPY GOES ----
                Below the manual actions, because this is a setting rather
                than something an Admin does on every visit, and above the
                rows so it is not buried under a long report. The four
                actions above are untouched by it. */}
            <DailyReportWhatsAppCard from={from} to={to} segment={segment} />

            {/* ---- THE ROWS, so the period can be read without opening a file ---- */}
            <Text style={[sa.label, { marginTop: SPACING.lg }]}>ON THE REPORT</Text>
            {report.rows.length === 0 ? (
              <Text style={sa.cardMeta}>
                {isSingleDay
                  ? `No ${segment} orders were placed on ${formatLongDateIST(from)}.`
                  : `No ${segment} orders were placed between ${formatLongDateIST(from)} and ${formatLongDateIST(to)}.`}
              </Text>
            ) : (
              report.rows.map((row) => (
                <View key={row.order_number} style={sa.card}>
                  <Text style={sa.cardTitle} numberOfLines={1}>
                    {row.establishment_name}
                  </Text>
                  <Text style={sa.cardMeta}>{row.date}</Text>
                  <Text style={sa.cardLine}>
                    Basic {money(row.basic_amount)}
                    {(row.discount ?? 0) > 0 ? ` · Discount ${money(row.discount ?? 0)}` : ''}
                    {' · '}Taxable {money(row.taxable_amount ?? row.basic_amount)}
                  </Text>
                  <Text style={sa.cardMeta}>
                    CGST {money(row.cgst)} · SGST {money(row.sgst)}
                    {row.igst > 0 ? ` · IGST ${money(row.igst)}` : ''}
                    {(row.round_off ?? 0) !== 0 ? ` · Round off ${money(row.round_off ?? 0)}` : ''}
                  </Text>
                  <Text style={[sa.cardLine, { fontWeight: '700' }]}>
                    Total {money(row.total ?? 0)}
                    {row.invoice_number ? `  ·  ${row.invoice_number}` : '  ·  not invoiced yet'}
                  </Text>
                </View>
              ))
            )}
          </>
        ) : null}
      </ScrollView>

      {/* The calendar the rest of the admin side already uses. `maxDate`
          keeps the report in the past, for the reason the field above gives. */}
      <SorterCalendar
        visible={picking !== null}
        value={picking === 'to' ? to : from}
        maxDate={todayIST()}
        title={picking === 'to' ? 'End date' : 'Start date'}
        onSelect={(key) => {
          if (picking === 'to') {
            setTo(key);
            if (key < from) setFrom(key);
          } else {
            setFrom(key);
            if (to < key) setTo(key);
          }
          setPicking(null);
        }}
        onClose={() => setPicking(null)}
      />
    </SafeAreaView>
  );
}

/* The Direct Entry order-date field, to the point: same height, same border,
   same icon-then-value reading order, so the two screens ask for a past date
   with one control rather than two that merely do the same job. */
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
  selectText: {
    flex: 1,
    color: COLORS.TextPrimary,
  },
});
