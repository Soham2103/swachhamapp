import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  View, Text, ScrollView, TouchableOpacity, ActivityIndicator, StyleSheet, TextInput, Modal,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { COLORS, SPACING, BORDER_RADIUS } from '../../constants/theme';
import { sa } from './styles';
import SorterCalendar from '../../components/sorter/SorterCalendar';
import { todayIST, formatLongDateIST } from '../../utils/istDates';
import superAdminApi, {
  OrderInformationReport, ReportableBusiness,
} from '../../services/superAdminApi';
import { extractErrorMessage } from '../../services/api';
import ReportPdfActions from './ReportPdfActions';
import ReportExcelButton from './ReportExcelButton';

/**
 * ORDER INFORMATION REPORT.
 *
 * Filters: Establishment Name, From Date, To Date. Once all three are
 * chosen the report is fetched — only that establishment's orders placed
 * between the two dates, both included — and shown one row per order:
 * Ordered Date, Order Number, then one column per item found in those
 * orders, holding that order's ordered quantity (0 when it does not have
 * the item).
 *
 * Read-only: the server builds it from the existing order records.
 */
export default function SuperAdminOrderInformationReportScreen({ navigation }: any) {
  const [businesses, setBusinesses] = useState<Array<{ id: string; name: string }>>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [businessId, setBusinessId] = useState('');
  const [from, setFrom] = useState<string | null>(null);
  const [to, setTo] = useState<string | null>(null);

  const [choosing, setChoosing] = useState(false);
  const [search, setSearch] = useState('');
  const [picking, setPicking] = useState<'from' | 'to' | null>(null);

  const [report, setReport] = useState<OrderInformationReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  /* ---- The establishments ---- */
  const loadBusinesses = useCallback(async () => {
    setLoadingList(true);
    setError('');
    try {
      const list = await superAdminApi.getReportableBusinesses();
      setBusinesses(list.map((b: ReportableBusiness) => ({ id: String(b.id), name: b.name })));
    } catch (e: any) {
      setError(extractErrorMessage(e, 'Could not load the establishments.'));
    } finally {
      setLoadingList(false);
    }
  }, []);

  useEffect(() => { void loadBusinesses(); }, [loadBusinesses]);

  const rangeProblem = from && to && from > to ? 'From Date cannot be later than To Date.' : '';

  /* ---- The report, once every filter is set ---- */
  const load = useCallback(async () => {
    if (!businessId || !from || !to || from > to) { setReport(null); return; }
    setLoading(true);
    setError('');
    try {
      setReport(await superAdminApi.getOrderInformationReport({ businessId, from, to }));
    } catch (e: any) {
      setError(extractErrorMessage(e, 'Could not build the report.'));
      setReport(null);
    } finally {
      setLoading(false);
    }
  }, [businessId, from, to]);

  useEffect(() => { void load(); }, [load]);

  const chosen = businesses.find((b) => b.id === businessId);
  const fileBase = `Order_Information_${(report?.business.name || 'Report')
    .replace(/[^A-Za-z0-9]+/g, '_')}_${from ?? ''}_to_${to ?? ''}`;
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q ? businesses.filter((b) => b.name.toLowerCase().includes(q)) : businesses;
  }, [businesses, search]);

  return (
    <SafeAreaView style={sa.container} edges={['top']}>
      <View style={sa.header}>
        <TouchableOpacity style={sa.iconBtn} onPress={() => navigation.goBack()} accessibilityLabel="Back">
          <Ionicons name="arrow-back" size={22} color={COLORS.TextPrimary} />
        </TouchableOpacity>
        <Text style={[sa.headerTitle, sa.flex]}>Order Information Report</Text>
      </View>

      <ScrollView contentContainerStyle={sa.scroll} keyboardShouldPersistTaps="handled">
        {/* ---- 1. ESTABLISHMENT ---- */}
        <Text style={sa.label}>ESTABLISHMENT NAME <Text style={sa.required}>*</Text></Text>
        <TouchableOpacity
          style={styles.select}
          onPress={() => setChoosing(true)}
          disabled={loadingList}
          accessibilityRole="button"
          accessibilityLabel={chosen ? `Establishment: ${chosen.name}` : 'Choose an establishment'}
        >
          <Ionicons name="business-outline" size={18} color={COLORS.Primary} />
          <Text style={[styles.selectText, !chosen && { color: COLORS.TextSecondary }]} numberOfLines={1}>
            {loadingList ? 'Loading…' : chosen ? chosen.name : 'Choose an establishment'}
          </Text>
          <Ionicons name="chevron-down" size={16} color={COLORS.TextSecondary} />
        </TouchableOpacity>

        {/* ---- 2. FROM and TO ---- */}
        <View style={styles.dateRow}>
          {(['from', 'to'] as const).map((which) => {
            const value = which === 'from' ? from : to;
            return (
              <View key={which} style={styles.dateCol}>
                <Text style={sa.label}>
                  {which === 'from' ? 'FROM DATE' : 'TO DATE'} <Text style={sa.required}>*</Text>
                </Text>
                <TouchableOpacity
                  style={styles.select}
                  onPress={() => setPicking(which)}
                  accessibilityRole="button"
                  accessibilityLabel={`${which === 'from' ? 'From' : 'To'} date`}
                >
                  <Ionicons name="calendar-outline" size={18} color={COLORS.Primary} />
                  <Text style={[styles.selectText, !value && { color: COLORS.TextSecondary }]} numberOfLines={1}>
                    {value ? formatLongDateIST(value) : 'Choose'}
                  </Text>
                </TouchableOpacity>
              </View>
            );
          })}
        </View>

        {/* ---- THE REPORT ---- */}
        {rangeProblem ? (
          <View style={[sa.errorBox, { marginTop: SPACING.md }]}>
            <Text style={sa.errorText}>{rangeProblem}</Text>
          </View>
        ) : error ? (
          <>
            <View style={[sa.errorBox, { marginTop: SPACING.md }]}>
              <Text style={sa.errorText}>{error}</Text>
            </View>
            <TouchableOpacity
              style={sa.buttonGhost}
              onPress={() => void (businesses.length ? load() : loadBusinesses())}
            >
              <Text style={sa.buttonGhostText}>Try again</Text>
            </TouchableOpacity>
          </>
        ) : !businessId || !from || !to ? (
          <Text style={[sa.cardMeta, { marginTop: SPACING.lg }]}>
            Choose an establishment, a From Date and a To Date to see the report.
          </Text>
        ) : loading ? (
          <ActivityIndicator style={{ marginTop: SPACING.xl }} color={COLORS.Primary} />
        ) : !report ? null : report.rows.length === 0 ? (
          <Text style={[sa.cardMeta, { marginTop: SPACING.lg }]}>
            {report.business.name} has no orders between {formatLongDateIST(report.from)} and{' '}
            {formatLongDateIST(report.to)}.
          </Text>
        ) : (
          <>
            <Text style={[sa.cardMeta, { marginTop: SPACING.md }]}>
              {report.business.name} · {report.rows.length} order{report.rows.length === 1 ? '' : 's'} ·{' '}
              {report.items.length} item{report.items.length === 1 ? '' : 's'}
            </Text>

            {/* Scrolled sideways: there is one column per item. */}
            <ScrollView horizontal showsHorizontalScrollIndicator style={{ marginTop: SPACING.sm }}>
              <View style={styles.table}>
                <View style={[styles.row, styles.headRow]}>
                  <Text style={[styles.cell, styles.date, styles.headText]}>Ordered Date</Text>
                  <Text style={[styles.cell, styles.ord, styles.headText]}>Order Number</Text>
                  {report.items.map((item) => (
                    <Text key={item} style={[styles.cell, styles.qty, styles.headText]}>{item}</Text>
                  ))}
                  <Text style={[styles.cell, styles.qty, styles.headText]}>Total</Text>
                </View>

                {report.rows.map((row) => (
                  <View key={row.order_id} style={styles.row}>
                    <Text style={[styles.cell, styles.date]}>{row.ordered_date_label}</Text>
                    <Text style={[styles.cell, styles.ord]}>{row.order_number}</Text>
                    {report.items.map((item) => {
                      const q = row.quantities[item] ?? 0;
                      return (
                        <Text
                          key={item}
                          style={[styles.cell, styles.qty, q === 0 && { color: COLORS.TextSecondary }]}
                        >
                          {q}
                        </Text>
                      );
                    })}
                    {/* The row's sum across every item. */}
                    <Text style={[styles.cell, styles.qty, styles.strong]}>{row.total}</Text>
                  </View>
                ))}

                <View style={[styles.row, styles.totalRow]}>
                  <Text style={[styles.cell, styles.date, styles.headText]}>Total</Text>
                  <Text style={[styles.cell, styles.ord, styles.headText]} />
                  {report.items.map((item) => (
                    <Text key={item} style={[styles.cell, styles.qty, styles.headText]}>
                      {report.item_totals[item] ?? 0}
                    </Text>
                  ))}
                  <Text style={[styles.cell, styles.qty, styles.headText]}>{report.grand_total}</Text>
                </View>
              </View>
            </ScrollView>

            {/* The same report, the same filters — as a PDF and as Excel,
                with the same options as the KG reports. */}
            <View style={{ marginTop: SPACING.md }}>
              <ReportPdfActions
                url={superAdminApi.orderInformationFileUrl('pdf', { businessId, from, to })}
                fileName={`${fileBase}.pdf`}
                title={`Order Information Report — ${report.business.name}`}
              />
              <ReportExcelButton
                url={superAdminApi.orderInformationFileUrl('xlsx', { businessId, from, to })}
                fileName={`${fileBase}.xlsx`}
                title={`Order Information Report — ${report.business.name}`}
              />
            </View>
          </>
        )}
      </ScrollView>

      {/* ---- The establishment picker ---- */}
      <Modal visible={choosing} transparent animationType="slide" onRequestClose={() => setChoosing(false)}>
        <View style={sa.modalBackdrop}>
          <View style={sa.modalSheet}>
            <View style={sa.header}>
              <Text style={[sa.headerTitle, { flex: 1 }]}>Choose an establishment</Text>
              <TouchableOpacity
                style={sa.iconBtn}
                onPress={() => { setChoosing(false); setSearch(''); }}
                accessibilityLabel="Close"
              >
                <Ionicons name="close" size={22} color={COLORS.TextPrimary} />
              </TouchableOpacity>
            </View>
            <View style={{ paddingHorizontal: SPACING.md, paddingBottom: SPACING.lg }}>
              <TextInput
                style={sa.input}
                value={search}
                onChangeText={setSearch}
                placeholder="Search"
                placeholderTextColor={COLORS.TextSecondary}
                autoCorrect={false}
              />
              <ScrollView style={{ maxHeight: 360, marginTop: SPACING.sm }} keyboardShouldPersistTaps="handled">
                {filtered.length === 0 ? (
                  <Text style={sa.cardMeta}>No establishment matches that.</Text>
                ) : filtered.map((b) => (
                  <TouchableOpacity
                    key={b.id}
                    style={[sa.choice, b.id === businessId && sa.choiceActive]}
                    onPress={() => { setBusinessId(b.id); setChoosing(false); setSearch(''); }}
                  >
                    <Text style={sa.choiceText} numberOfLines={1}>{b.name}</Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>
            </View>
          </View>
        </View>
      </Modal>

      <SorterCalendar
        visible={picking !== null}
        value={picking === 'from' ? from : to}
        maxDate={todayIST()}
        title={picking === 'from' ? 'From Date' : 'To Date'}
        onSelect={(key) => {
          if (picking === 'from') setFrom(key); else setTo(key);
          setPicking(null);
        }}
        onClose={() => setPicking(null)}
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
  dateRow: { flexDirection: 'row', gap: SPACING.sm, marginTop: SPACING.md },
  dateCol: { flex: 1 },

  /* Fixed widths, because the table scrolls sideways; lines between the
     columns keep each order's figures in its own cell. */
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
  date: { width: 92 },
  ord: { width: 130 },
  qty: { width: 90, textAlign: 'right' },
  strong: { fontWeight: '700' },
});
