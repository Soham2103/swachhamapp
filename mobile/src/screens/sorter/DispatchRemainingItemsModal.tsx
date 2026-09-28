import React, { useMemo, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Modal,
  TouchableOpacity,
  ActivityIndicator,
  ScrollView,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { COLORS, SPACING, BORDER_RADIUS } from '../../constants/theme';
import { SorterOrderItem } from '../../services/sorterApi';

/**
 * DISPATCH REMAINING ITEMS — the release half of the pending workflow.
 *
 * `PendingItemsModal` is the other half and is untouched: it is where the
 * Sorter HOLDS pieces back, as a quantity, at the moment an order is
 * finished. This is where those held pieces are later let go, one line at a
 * time, as each becomes ready.
 *
 * WHY A TICK HERE AND A QUANTITY THERE. Holding needs a number -- "two stay,
 * three go" -- which is why the other modal replaced a checkbox list.
 * Releasing does not: a line is either still being worked on or it is
 * finished, and a partially-released line would mean splitting one hold into
 * two, which nothing downstream models. So this is a tick, and ticking a
 * line releases ALL of its held pieces.
 *
 * NOTHING IS DISPATCHED HERE, STRICTLY SPEAKING. Releasing a line sets its
 * pending quantity to zero, which returns it to the pool that goes out with
 * the order's next dispatch -- the existing order-level workflow then decides
 * when the order itself is ready. No second order is created and no new
 * status is invented; see `setItemPendingQuantity` on the server.
 */

interface Props {
  visible: boolean;
  orderNumber: string;
  /** Every line of the order. Held ones are picked out here. */
  items: SorterOrderItem[];
  busy: boolean;
  /** Called with the order_item ids the Sorter ticked. */
  onDispatch: (orderItemIds: string[]) => void;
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
  const [selected, setSelected] = useState<Set<string>>(new Set());

  // The two halves of the order, derived from the server's own figures so
  // this screen never has an opinion the database does not share.
  const remaining = useMemo(() => items.filter((i) => i.pending_quantity > 0), [items]);
  const dispatched = useMemo(() => items.filter((i) => i.pending_quantity <= 0), [items]);

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const close = () => {
    if (busy) return;
    setSelected(new Set());
    onClose();
  };

  const canDispatch = selected.size > 0 && !busy;

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={close}>
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <View style={styles.header}>
            {/* A modal, so back is a close -- the routing is not touched. */}
            <TouchableOpacity onPress={close} style={styles.headerBtn} disabled={busy}>
              <Ionicons name="arrow-back" size={22} color={busy ? COLORS.TextSecondary : COLORS.Primary} />
            </TouchableOpacity>
            <View style={{ flex: 1 }}>
              <Text style={styles.title}>Dispatch Remaining Items</Text>
              <Text style={styles.subtitle}>Order #{orderNumber}</Text>
            </View>
          </View>

          <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
            {dispatched.length > 0 ? (
              <>
                <Text style={styles.sectionTitle}>Already Going Out</Text>
                {dispatched.map((item) => (
                  <View key={item.id} style={styles.doneRow}>
                    <Ionicons name="checkmark-circle" size={18} color={COLORS.Success} />
                    <Text style={styles.doneText} numberOfLines={2}>
                      {item.item_name}
                    </Text>
                    <Text style={styles.doneQty}>{item.delivery_quantity}</Text>
                  </View>
                ))}
              </>
            ) : null}

            <Text style={styles.sectionTitle}>Remaining Items</Text>
            {remaining.length === 0 ? (
              <Text style={styles.empty}>
                Nothing is being held on this order. Everything goes out with the next dispatch.
              </Text>
            ) : (
              remaining.map((item) => {
                const isSelected = selected.has(item.id);
                return (
                  <TouchableOpacity
                    key={item.id}
                    style={[styles.row, isSelected && styles.rowSelected]}
                    onPress={() => toggle(item.id)}
                    disabled={busy}
                    activeOpacity={0.75}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: isSelected }}
                    accessibilityLabel={`${item.item_name}, ${item.pending_quantity} held`}
                  >
                    <Ionicons
                      name={isSelected ? 'checkbox' : 'square-outline'}
                      size={20}
                      color={isSelected ? COLORS.Primary : COLORS.TextSecondary}
                    />
                    <View style={{ flex: 1 }}>
                      <Text style={styles.rowName} numberOfLines={2}>{item.item_name}</Text>
                      <Text style={styles.rowMeta}>
                        {item.pending_quantity} of {item.original_quantity} held at Swachham
                      </Text>
                    </View>
                  </TouchableOpacity>
                );
              })
            )}
          </ScrollView>

          <View style={styles.footer}>
            <Text style={styles.footerCount}>
              {selected.size} of {remaining.length} selected
            </Text>
            <TouchableOpacity
              style={[styles.dispatchBtn, !canDispatch && styles.dispatchBtnDisabled]}
              disabled={!canDispatch}
              onPress={() => onDispatch(Array.from(selected))}
              activeOpacity={0.85}
            >
              {busy ? (
                <ActivityIndicator color={COLORS.Surface} />
              ) : (
                <Text style={styles.dispatchText}>DISPATCH SELECTED ITEMS</Text>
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

  doneRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.xs,
    paddingVertical: 7,
  },
  doneText: { flex: 1, fontSize: 13, color: COLORS.TextSecondary },
  doneQty: { fontSize: 13, fontWeight: '700', color: COLORS.TextSecondary },

  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
    padding: SPACING.sm,
    marginBottom: SPACING.xs,
    borderRadius: BORDER_RADIUS.sm,
    borderWidth: 1,
    borderColor: COLORS.Border,
    backgroundColor: COLORS.Surface,
  },
  rowSelected: { borderColor: COLORS.Primary, backgroundColor: COLORS.Accent + '22' },
  rowName: { fontSize: 14, fontWeight: '600', color: COLORS.TextPrimary },
  rowMeta: { fontSize: 11, color: COLORS.TextSecondary, marginTop: 2 },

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
