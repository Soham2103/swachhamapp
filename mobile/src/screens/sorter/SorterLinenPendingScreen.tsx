import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  View, Text, ScrollView, TouchableOpacity, ActivityIndicator, StyleSheet, Alert, TextInput, Modal,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import * as FileSystem from 'expo-file-system/legacy';
import { COLORS, SPACING, BORDER_RADIUS } from '../../constants/theme';
import { sa } from '../superadmin/styles';
import sorterApi, { LinenPendingOrderOption, LinenPendingReport } from '../../services/sorterApi';
import { extractErrorMessage } from '../../services/api';
import { generateLinenPendingPdf } from '../../utils/linenPendingPdf';
// The same PDF actions every other PDF in the app uses.
import { runPdfFileAction, PdfFileAction } from '../superadmin/SuperAdminBusinessAccountScreen';

/**
 * LINEN PENDING REPORT — one partly-dispatched order, dispatch by dispatch.
 *
 * Pick an establishment, then one of ITS Partially Completed orders (only
 * those — not every order it has), and the report is built for that order:
 * per item, every dispatch in date order with what was still pending after
 * it, and items not dispatched yet with everything pending. More Options
 * then offers View, Print, Save (to Downloads) and Share.
 *
 * Read-only: it changes no order, item or dispatch.
 */

const MORE_OPTIONS: Array<{ action: PdfFileAction; icon: string; label: string }> = [
  { action: 'open', icon: 'eye-outline', label: 'View PDF' },
  { action: 'print', icon: 'print-outline', label: 'Print PDF' },
  { action: 'save', icon: 'download-outline', label: 'Save PDF' },
  { action: 'share', icon: 'share-social-outline', label: 'Share PDF' },
];

/** The phone's Downloads folder, where Save PDF's folder picker opens. */
function downloadsFolderUri(): string | null {
  try {
    return FileSystem.StorageAccessFramework.getUriForDirectoryInRoot('Download');
  } catch {
    return null;
  }
}

export default function SorterLinenPendingScreen({ navigation }: any) {
  const [businesses, setBusinesses] = useState<Array<{ id: string; name: string }>>([]);
  const [businessId, setBusinessId] = useState('');
  const [orders, setOrders] = useState<LinenPendingOrderOption[]>([]);
  const [orderId, setOrderId] = useState('');
  const [report, setReport] = useState<LinenPendingReport | null>(null);
  const [file, setFile] = useState<{ uri: string; fileName: string } | null>(null);

  const [loadingList, setLoadingList] = useState(true);
  const [loadingOrders, setLoadingOrders] = useState(false);
  const [building, setBuilding] = useState(false);
  const [error, setError] = useState('');
  const [choosing, setChoosing] = useState<'business' | 'order' | null>(null);
  const [search, setSearch] = useState('');
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);

  /* ---- Establishments: the Gate Pass's own list ---- */
  const loadBusinesses = useCallback(async () => {
    setLoadingList(true);
    setError('');
    try {
      const list = await sorterApi.getGatePassBusinesses();
      setBusinesses(list.map((b) => ({ id: String(b.id), name: b.name })));
    } catch (e: any) {
      setError(extractErrorMessage(e, 'Could not load the establishments.'));
    } finally {
      setLoadingList(false);
    }
  }, []);

  useEffect(() => { void loadBusinesses(); }, [loadBusinesses]);

  /* ---- That establishment's Partially Completed orders ---- */
  useEffect(() => {
    setOrders([]);
    setOrderId('');
    setReport(null);
    setFile(null);
    if (!businessId) return;
    let cancelled = false;
    (async () => {
      setLoadingOrders(true);
      setError('');
      try {
        const list = await sorterApi.getLinenPendingOrders(businessId);
        if (!cancelled) setOrders(list);
      } catch (e: any) {
        if (!cancelled) setError(extractErrorMessage(e, 'Could not load the orders.'));
      } finally {
        if (!cancelled) setLoadingOrders(false);
      }
    })();
    return () => { cancelled = true; };
  }, [businessId]);

  /* ---- The report and its PDF, once both are chosen ---- */
  const build = useCallback(async (forBusiness: string, forOrder: string) => {
    setBuilding(true);
    setError('');
    setReport(null);
    setFile(null);
    try {
      const data = await sorterApi.getLinenPendingReport({
        businessId: forBusiness,
        orderId: forOrder,
      });
      setReport(data);
      setFile(
        await generateLinenPendingPdf({
          establishment_name: data.establishment_name,
          order_number: data.order_number,
          order_date: data.order_date,
          items: data.items,
        })
      );
    } catch (e: any) {
      setError(extractErrorMessage(e, 'Could not build the Linen Pending Report.'));
    } finally {
      setBuilding(false);
    }
  }, []);

  useEffect(() => {
    if (businessId && orderId) void build(businessId, orderId);
  }, [businessId, orderId, build]);

  const runAction = async (action: PdfFileAction) => {
    if (actionBusy || !file) return;
    setActionBusy(true);
    try {
      await runPdfFileAction(action, file, {
        printTempName: 'linen-pending-report.pdf',
        saveName: file.fileName,
        shareTitle: 'Linen Pending Report',
        savedMessage: 'The Linen Pending Report was saved to Downloads.',
        saveInitialDirectory: downloadsFolderUri(),
      });
    } catch (e: any) {
      Alert.alert('PDF', e?.message || 'Could not complete that PDF action.');
    } finally {
      setActionBusy(false);
    }
  };

  const chosenBusiness = businesses.find((b) => b.id === businessId);
  const chosenOrder = orders.find((o) => o.id === orderId);

  const filteredBusinesses = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q ? businesses.filter((b) => b.name.toLowerCase().includes(q)) : businesses;
  }, [businesses, search]);
  const filteredOrders = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q ? orders.filter((o) => o.order_number.toLowerCase().includes(q)) : orders;
  }, [orders, search]);

  const closePicker = () => { setChoosing(null); setSearch(''); };

  return (
    <SafeAreaView style={sa.container} edges={['top']}>
      <View style={sa.header}>
        <TouchableOpacity style={sa.iconBtn} onPress={() => navigation.goBack()}>
          <Ionicons name="arrow-back" size={22} color={COLORS.TextPrimary} />
        </TouchableOpacity>
        <Text style={[sa.headerTitle, sa.flex]}>Linen Pending Report</Text>
      </View>

      <ScrollView contentContainerStyle={sa.scroll} keyboardShouldPersistTaps="handled">
        {/* ---- ESTABLISHMENT ---- */}
        <Text style={sa.label}>ESTABLISHMENT NAME <Text style={sa.required}>*</Text></Text>
        <TouchableOpacity
          style={styles.select}
          onPress={() => setChoosing('business')}
          disabled={loadingList}
          accessibilityRole="button"
          accessibilityLabel={chosenBusiness ? `Establishment: ${chosenBusiness.name}` : 'Choose an establishment'}
        >
          <Ionicons name="business-outline" size={18} color={COLORS.Primary} />
          <Text
            style={[styles.selectText, !chosenBusiness && { color: COLORS.TextSecondary }]}
            numberOfLines={2}
          >
            {loadingList ? 'Loading…' : chosenBusiness ? chosenBusiness.name : 'Choose an establishment'}
          </Text>
          <Ionicons name="chevron-down" size={16} color={COLORS.TextSecondary} />
        </TouchableOpacity>

        {/* ---- ORDER NUMBER: Partially Completed orders of that establishment only ---- */}
        <Text style={[sa.label, { marginTop: SPACING.md }]}>
          ORDER NUMBER <Text style={sa.required}>*</Text>
        </Text>
        <TouchableOpacity
          style={[styles.select, (!businessId || loadingOrders) && { opacity: 0.6 }]}
          onPress={() => setChoosing('order')}
          disabled={!businessId || loadingOrders || orders.length === 0}
          accessibilityRole="button"
          accessibilityLabel={chosenOrder ? `Order: ${chosenOrder.order_number}` : 'Choose an order number'}
        >
          <Ionicons name="receipt-outline" size={18} color={COLORS.Primary} />
          <Text
            style={[styles.selectText, !chosenOrder && { color: COLORS.TextSecondary }]}
            numberOfLines={2}
          >
            {!businessId
              ? 'Choose an establishment first'
              : loadingOrders
                ? 'Loading…'
                : chosenOrder
                  ? chosenOrder.order_number
                  : orders.length === 0
                    ? 'No partially pending orders'
                    : 'Choose an order number'}
          </Text>
          <Ionicons name="chevron-down" size={16} color={COLORS.TextSecondary} />
        </TouchableOpacity>
        {businessId && !loadingOrders && orders.length === 0 && !error ? (
          <Text style={[sa.cardMeta, { marginTop: SPACING.xs }]}>
            {chosenBusiness?.name || 'This establishment'} has no orders that were partially pending.
          </Text>
        ) : null}

        {/* ---- THE REPORT ---- */}
        {error ? (
          <>
            <View style={[sa.errorBox, { marginTop: SPACING.md }]}>
              <Text style={sa.errorText}>{error}</Text>
            </View>
            <TouchableOpacity
              style={sa.buttonGhost}
              onPress={() => void (businessId && orderId ? build(businessId, orderId) : loadBusinesses())}
            >
              <Text style={sa.buttonGhostText}>Try again</Text>
            </TouchableOpacity>
          </>
        ) : building ? (
          <ActivityIndicator style={{ marginTop: SPACING.xl }} color={COLORS.Primary} />
        ) : report ? (
          <>
            <View style={[sa.card, { marginTop: SPACING.md }]}>
              <Text style={sa.cardTitle}>{report.establishment_name}</Text>
              <Text style={sa.cardMeta}>
                {report.order_number} · Order date {report.order_date}
              </Text>
              <Text style={[sa.cardLine, { marginTop: SPACING.xs }]}>
                {report.items.length} item{report.items.length === 1 ? '' : 's'} · Pending{' '}
                {report.items.reduce((sum, i) => sum + i.pending_quantity, 0)} pcs
              </Text>
            </View>

            <TouchableOpacity
              style={[sa.button, { marginTop: SPACING.sm }, !file && sa.buttonDisabled]}
              onPress={() => setOptionsOpen(true)}
              disabled={!file}
              accessibilityRole="button"
              accessibilityLabel="More Options"
            >
              <Text style={sa.buttonText}>More Options</Text>
            </TouchableOpacity>
            {file ? (
              <Text style={[sa.cardMeta, { marginTop: SPACING.xs }]}>
                The file is named {file.fileName}.
              </Text>
            ) : null}

            {/* What the PDF says, readable without opening it. */}
            <Text style={[sa.label, { marginTop: SPACING.lg }]}>ON THE REPORT</Text>
            {report.items.map((item) => (
              <View key={item.order_item_id} style={styles.itemBlock}>
                <View style={styles.itemHead}>
                  <Text style={styles.itemName} numberOfLines={2}>{item.item_name}</Text>
                  <Text style={styles.itemOrdered}>Order {item.order_quantity}</Text>
                </View>
                {item.dispatches.length === 0 ? (
                  <View style={styles.line}>
                    <Text style={[styles.lineDate, styles.muted]}>Not dispatched</Text>
                    <Text style={styles.lineQty}>0</Text>
                    <Text style={[styles.linePending, styles.pending]}>{item.order_quantity} pending</Text>
                  </View>
                ) : (
                  item.dispatches.map((d, i) => (
                    <View key={`${item.order_item_id}-${i}`} style={styles.line}>
                      <Text style={styles.lineDate}>{d.dispatched_date}</Text>
                      <Text style={styles.lineQty}>{d.dispatched_quantity} sent</Text>
                      <Text style={[styles.linePending, d.pending_quantity > 0 && styles.pending]}>
                        {d.pending_quantity} pending
                      </Text>
                    </View>
                  ))
                )}
              </View>
            ))}
          </>
        ) : businessId && orderId ? null : (
          <Text style={[sa.cardMeta, { marginTop: SPACING.lg }]}>
            Choose an establishment and one of its partially pending orders.
          </Text>
        )}
      </ScrollView>

      {/* ---- PICKER: establishment or order ----
          A real modal over the whole screen (not a view in the page's
          flow), padded on both sides and capped in height, so the cards fit
          any phone without clipping or sideways overflow. */}
      <Modal
        visible={choosing !== null}
        transparent
        animationType="slide"
        onRequestClose={closePicker}
      >
        <View style={styles.pickerBackdrop}>
          <View style={styles.pickerSheet}>
            <Text style={styles.pickerTitle}>
              {choosing === 'business' ? 'Choose an establishment' : 'Choose an order number'}
            </Text>
            <TextInput
              style={[sa.input, styles.pickerSearch]}
              value={search}
              onChangeText={setSearch}
              placeholder="Search"
              placeholderTextColor={COLORS.TextSecondary}
              autoCorrect={false}
            />
            <ScrollView
              style={styles.pickerList}
              contentContainerStyle={styles.pickerListContent}
              keyboardShouldPersistTaps="handled"
            >
              {choosing === 'business'
                ? filteredBusinesses.length === 0
                  ? <Text style={sa.cardMeta}>No establishment matches that.</Text>
                  : filteredBusinesses.map((b) => (
                    <TouchableOpacity
                      key={b.id}
                      style={[sa.choice, b.id === businessId && sa.choiceActive]}
                      onPress={() => { setBusinessId(b.id); closePicker(); }}
                    >
                      <Text style={sa.choiceText} numberOfLines={2}>{b.name}</Text>
                    </TouchableOpacity>
                  ))
                : filteredOrders.length === 0
                  ? <Text style={sa.cardMeta}>No order matches that.</Text>
                  : filteredOrders.map((o) => (
                    <TouchableOpacity
                      key={o.id}
                      style={[sa.choice, o.id === orderId && sa.choiceActive]}
                      onPress={() => { setOrderId(o.id); closePicker(); }}
                    >
                      <View style={styles.orderChoice}>
                        <Text style={styles.orderChoiceNumber} numberOfLines={1}>
                          {o.order_number}
                        </Text>
                        <Text style={styles.orderChoiceMeta} numberOfLines={1}>
                          {o.order_date}
                          {o.pending_now === false ? ' · Fully dispatched' : ' · Partially pending'}
                        </Text>
                      </View>
                    </TouchableOpacity>
                  ))}
            </ScrollView>
            <TouchableOpacity style={[sa.buttonGhost, styles.pickerCancel]} onPress={closePicker}>
              <Text style={sa.buttonGhostText}>Cancel</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* ---- MORE OPTIONS ---- */}
      <Modal
        visible={optionsOpen && file !== null}
        transparent
        animationType="slide"
        onRequestClose={() => !actionBusy && setOptionsOpen(false)}
      >
        <View style={sa.modalBackdrop}>
          <View style={sa.modalSheet}>
            <View style={styles.sheetHead}>
              <Text style={[sa.cardTitle, { flex: 1 }]} numberOfLines={1}>
                {file?.fileName || 'Linen Pending Report'}
              </Text>
              <TouchableOpacity
                onPress={() => setOptionsOpen(false)}
                disabled={actionBusy}
                accessibilityLabel="Close"
              >
                <Ionicons name="close" size={22} color={COLORS.TextPrimary} />
              </TouchableOpacity>
            </View>
            {actionBusy ? (
              <View style={styles.busyRow}>
                <ActivityIndicator color={COLORS.Primary} />
                <Text style={sa.choiceText}>Preparing PDF…</Text>
              </View>
            ) : (
              MORE_OPTIONS.map(({ action, icon, label }) => (
                <TouchableOpacity
                  key={action}
                  style={sa.choice}
                  onPress={() => void runAction(action)}
                  accessibilityRole="button"
                  accessibilityLabel={label}
                >
                  <View style={styles.optionRow}>
                    <Ionicons name={icon as any} size={20} color={COLORS.Primary} />
                    <Text style={sa.choiceText}>{label}</Text>
                  </View>
                </TouchableOpacity>
              ))
            )}
          </View>
        </View>
      </Modal>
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
  selectText: { flex: 1, minWidth: 0, color: COLORS.TextPrimary },
  /* The picker sheet: full width, padded, never taller than most of the
     screen; the list scrolls inside it. */
  pickerBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' },
  pickerSheet: {
    width: '100%',
    maxHeight: '80%',
    backgroundColor: COLORS.Background,
    borderTopLeftRadius: BORDER_RADIUS.lg,
    borderTopRightRadius: BORDER_RADIUS.lg,
    paddingHorizontal: SPACING.md,
    paddingTop: SPACING.md,
    paddingBottom: SPACING.lg,
  },
  pickerTitle: { fontSize: 17, fontWeight: '700', color: COLORS.TextPrimary },
  pickerSearch: { marginTop: SPACING.sm },
  pickerList: { marginTop: SPACING.sm, flexGrow: 0, flexShrink: 1 },
  pickerListContent: { paddingBottom: SPACING.xs },
  pickerCancel: { marginTop: SPACING.sm },
  orderChoice: { flex: 1, minWidth: 0 },
  orderChoiceNumber: { fontSize: 14, fontWeight: '700', color: COLORS.TextPrimary },
  orderChoiceMeta: { fontSize: 12, color: COLORS.TextSecondary, marginTop: 2 },
  itemBlock: {
    borderWidth: 1,
    borderColor: COLORS.Border,
    borderRadius: BORDER_RADIUS.sm,
    backgroundColor: COLORS.Surface,
    padding: SPACING.sm,
    marginTop: SPACING.sm,
  },
  itemHead: { flexDirection: 'row', alignItems: 'flex-start', gap: SPACING.sm, marginBottom: 4 },
  itemName: { flex: 1, fontWeight: '700', color: COLORS.TextPrimary },
  itemOrdered: { fontWeight: '700', color: COLORS.TextPrimary },
  line: { flexDirection: 'row', alignItems: 'center', paddingVertical: 3 },
  lineDate: { flex: 1.3, fontSize: 12, color: COLORS.TextPrimary },
  lineQty: { flex: 1, fontSize: 12, color: COLORS.TextPrimary, textAlign: 'right' },
  linePending: { flex: 1.2, fontSize: 12, color: COLORS.TextPrimary, textAlign: 'right' },
  pending: { color: '#B45309', fontWeight: '700' },
  muted: { color: COLORS.TextSecondary, fontStyle: 'italic' },
  sheetHead: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm, marginBottom: SPACING.sm },
  busyRow: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm, paddingVertical: SPACING.sm },
  optionRow: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm },
});
