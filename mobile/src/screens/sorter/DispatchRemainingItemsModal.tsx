import React, { useEffect, useMemo, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Modal,
  TouchableOpacity,
  ActivityIndicator,
  ScrollView,
  TextInput,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { COLORS, SPACING, BORDER_RADIUS } from '../../constants/theme';
import { SorterOrderItem } from '../../services/sorterApi';

/**
 * SEND REMAINING ITEMS — the release half of the pending workflow.
 *
 * `PendingItemsModal` is the other half: it is where the Sorter HOLDS pieces
 * back, as a quantity, when an order is marked ready. This is where those
 * pieces are later sent out.
 *
 * SEND PENDING ITEMS. Lists every pending item with its remaining pending
 * quantity and an input for how many are COMPLETED NOW (starting at 0).
 * SEND REMAINING ITEMS sends exactly those pieces — plus any finished pieces
 * not yet sent — through the order's dispatch, under the same order number.
 * What is not entered stays pending for the next send; this can be repeated
 * until nothing is left.
 *
 * Pieces dispatched earlier are shown for reference only and can never be
 * sent again — the server enforces that as well.
 */

/** Pieces of a line not yet dispatched (falls back to all of it on an older server). */
export const remainingOf = (item: SorterOrderItem) =>
  item.remaining_quantity ?? Math.max(0, item.original_quantity - (item.dispatched_quantity ?? 0));
/** Of those, the pieces already released and ready to go. */
export const readyToSendOf = (item: SorterOrderItem) =>
  Math.max(0, remainingOf(item) - (item.pending_quantity || 0));

/** One line of the plan: how many pieces of this item go out now. */
export interface SendPlanLine {
  orderItemId: string;
  sendQuantity: number;
}

interface Props {
  visible: boolean;
  orderNumber: string;
  /** Every line of the order. */
  items: SorterOrderItem[];
  busy: boolean;
  /** Called with the quantity to send for every line that still has pieces left. */
  onDispatch: (plan: SendPlanLine[]) => void;
  onClose: () => void;
}

export default function DispatchRemainingItemsModal({
  visible,
  orderNumber,
  items,
  busy,
  onDispatch,
  onClose,
}: Props) {
  /*
   * THE PENDING ITEMS, each with its remaining pending quantity and an input
   * for how many of those are COMPLETED NOW. Only what is entered goes out;
   * the rest stays pending for a later send. Pieces already sent are shown
   * for reference and can never be sent again (the server enforces it too).
   */
  const pendingItems = useMemo(() => items.filter((i) => (i.pending_quantity || 0) > 0), [items]);
  const dispatched = useMemo(() => items.filter((i) => (i.dispatched_quantity ?? 0) > 0), [items]);
  // Finished but not sent yet (not pending): these go with this send as well.
  const waiting = useMemo(() => items.filter((i) => readyToSendOf(i) > 0), [items]);

  /** What the Sorter typed, per line, as text so a cleared field stays cleared. */
  const [entered, setEntered] = useState<Record<string, string>>({});

  // Every time the sheet opens, the completed quantities start at 0.
  useEffect(() => {
    if (!visible) return;
    const seeded: Record<string, string> = {};
    for (const item of pendingItems) seeded[item.id] = '0';
    setEntered(seeded);
  }, [visible, pendingItems]);

  const rows = pendingItems.map((item) => {
    const max = item.pending_quantity || 0;
    const raw = (entered[item.id] ?? '0').trim();
    let error: string | null = null;
    let send = 0;
    if (raw === '') {
      send = 0;
    } else if (!/^\d+$/.test(raw)) {
      error = 'Whole pieces only.';
    } else {
      send = Number(raw);
      if (send > max) error = `Only ${max} piece(s) of this item are pending.`;
    }
    return { item, max, raw, send: error ? 0 : send, error, stays: error ? max : max - send };
  });

  const hasError = rows.some((r) => r.error);
  const waitingTotal = waiting.reduce((sum, i) => sum + readyToSendOf(i), 0);
  const totalSend = rows.reduce((sum, r) => sum + r.send, 0) + waitingTotal;
  const totalStays = rows.reduce((sum, r) => sum + r.stays, 0);
  const canDispatch = !busy && !hasError && totalSend > 0;

  /** The plan: for every line with pieces left, how many go out now. */
  const plan = (): SendPlanLine[] =>
    items
      .filter((i) => remainingOf(i) > 0)
      .map((i) => {
        const row = rows.find((r) => r.item.id === i.id);
        return { orderItemId: i.id, sendQuantity: readyToSendOf(i) + (row ? row.send : 0) };
      });

  const close = () => {
    if (busy) return;
    onClose();
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={close}>
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <View style={styles.header}>
            <TouchableOpacity onPress={close} style={styles.headerBtn} disabled={busy}>
              <Ionicons name="arrow-back" size={22} color={busy ? COLORS.TextSecondary : COLORS.Primary} />
            </TouchableOpacity>
            <View style={{ flex: 1 }}>
              <Text style={styles.title}>Send Pending Items</Text>
              <Text style={styles.subtitle}>Order {orderNumber}</Text>
            </View>
          </View>

          <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
            {dispatched.length > 0 ? (
              <>
                <Text style={styles.sectionTitle}>Already Dispatched</Text>
                {dispatched.map((item) => (
                  <View key={item.id} style={styles.doneRow}>
                    <Ionicons name="checkmark-circle" size={18} color={COLORS.Success} />
                    <Text style={styles.doneText} numberOfLines={2}>
                      {item.item_name}
                    </Text>
                    <Text style={styles.doneQty}>{item.dispatched_quantity}</Text>
                  </View>
                ))}
              </>
            ) : null}

            {waiting.length > 0 ? (
              <>
                <Text style={styles.sectionTitle}>Finished, Going With This Send</Text>
                {waiting.map((item) => (
                  <View key={item.id} style={styles.doneRow}>
                    <Ionicons name="arrow-forward-circle" size={18} color={COLORS.Primary} />
                    <Text style={styles.doneText} numberOfLines={2}>
                      {item.item_name}
                    </Text>
                    <Text style={styles.doneQty}>{readyToSendOf(item)}</Text>
                  </View>
                ))}
              </>
            ) : null}

            <Text style={styles.sectionTitle}>Pending Items</Text>
            {pendingItems.length === 0 ? (
              <Text style={styles.empty}>Nothing is pending on this order.</Text>
            ) : (
              <>
                <Text style={styles.help}>
                  Enter how many pieces of each pending item are completed now. Only those are
                  sent; the rest stays pending on this order.
                </Text>
                <View style={styles.headRow}>
                  <Text style={[styles.headCell, styles.colName]}>Item</Text>
                  <Text style={[styles.headCell, styles.colNum]}>Pending</Text>
                  <Text style={[styles.headCell, styles.colNum]}>Done now</Text>
                  <Text style={[styles.headCell, styles.colNum]}>Still</Text>
                </View>
                {rows.map((r) => (
                  <View key={r.item.id}>
                    <View style={styles.row}>
                      <View style={styles.colName}>
                        <Text style={styles.rowName} numberOfLines={2}>{r.item.item_name}</Text>
                        {(r.item.dispatched_quantity ?? 0) > 0 ? (
                          <Text style={styles.rowMeta}>{r.item.dispatched_quantity} already sent</Text>
                        ) : null}
                      </View>
                      <Text style={[styles.num, styles.colNum]}>{r.max}</Text>
                      <TextInput
                        style={[styles.input, styles.colNum, r.error ? styles.inputError : null]}
                        value={r.raw}
                        onChangeText={(next) =>
                          setEntered((current) => ({ ...current, [r.item.id]: next }))
                        }
                        keyboardType="number-pad"
                        selectTextOnFocus
                        editable={!busy}
                        accessibilityLabel={`Pieces of ${r.item.item_name} completed now`}
                      />
                      <Text style={[styles.num, styles.colNum, r.stays > 0 && styles.stays]}>
                        {r.stays}
                      </Text>
                    </View>
                    {r.error ? <Text style={styles.error}>{r.error}</Text> : null}
                  </View>
                ))}
              </>
            )}
          </ScrollView>

          <View style={styles.footer}>
            <Text style={styles.footerCount}>
              {totalSend} piece(s) to send · {totalStays} stay pending
            </Text>
            <TouchableOpacity
              style={[styles.dispatchBtn, !canDispatch && styles.dispatchBtnDisabled]}
              disabled={!canDispatch}
              onPress={() => onDispatch(plan())}
              activeOpacity={0.85}
            >
              {busy ? (
                <ActivityIndicator color={COLORS.Surface} />
              ) : (
                <Text style={styles.dispatchText}>SEND REMAINING ITEMS ({totalSend})</Text>
              )}
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: COLORS.Background,
    borderTopLeftRadius: BORDER_RADIUS.lg,
    borderTopRightRadius: BORDER_RADIUS.lg,
    maxHeight: '88%',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.xs,
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: COLORS.Border,
  },
  headerBtn: { padding: 4 },
  title: { fontSize: 16, fontWeight: '800', color: COLORS.PrimaryDark },
  subtitle: { fontSize: 12, color: COLORS.TextSecondary, marginTop: 1 },

  body: { padding: SPACING.md, paddingBottom: SPACING.lg },
  sectionTitle: {
    fontSize: 12,
    fontWeight: '800',
    color: COLORS.PrimaryDark,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    marginTop: SPACING.md,
    marginBottom: SPACING.xs,
  },
  empty: { fontSize: 13, color: COLORS.TextSecondary, lineHeight: 19 },
  help: { fontSize: 12, color: COLORS.TextSecondary, lineHeight: 18, marginBottom: SPACING.sm },

  doneRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.xs,
    paddingVertical: 7,
  },
  doneText: { flex: 1, fontSize: 13, color: COLORS.TextSecondary },
  doneQty: { fontSize: 13, fontWeight: '700', color: COLORS.TextSecondary },

  headRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingBottom: 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: COLORS.Border,
  },
  headCell: { fontSize: 11, fontWeight: '700', color: COLORS.TextSecondary, textTransform: 'uppercase' },
  colName: { flex: 1, paddingRight: SPACING.xs },
  colNum: { width: 58, textAlign: 'center' },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: SPACING.xs,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: COLORS.Border,
  },
  rowName: { fontSize: 14, fontWeight: '600', color: COLORS.TextPrimary },
  rowMeta: { fontSize: 11, color: '#8A5200', marginTop: 2 },
  num: { fontSize: 14, fontWeight: '600', color: COLORS.TextPrimary },
  stays: { color: '#8A5200', fontWeight: '800' },
  input: {
    height: 40,
    marginHorizontal: 4,
    borderWidth: 1,
    borderColor: COLORS.Border,
    borderRadius: BORDER_RADIUS.sm,
    backgroundColor: COLORS.Surface,
    fontSize: 15,
    fontWeight: '700',
    color: COLORS.TextPrimary,
  },
  inputError: { borderColor: COLORS.Error },
  error: { fontSize: 12, color: COLORS.Error, marginTop: 2, marginBottom: 4 },

  footer: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: COLORS.Border,
    padding: SPACING.md,
    backgroundColor: COLORS.Surface,
  },
  footerCount: { fontSize: 12, color: COLORS.TextSecondary, marginBottom: SPACING.xs },
  dispatchBtn: {
    minHeight: 48,
    borderRadius: BORDER_RADIUS.sm,
    backgroundColor: COLORS.Primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dispatchBtnDisabled: { opacity: 0.5 },
  dispatchText: { color: COLORS.Surface, fontWeight: '800', letterSpacing: 0.5 },
});
