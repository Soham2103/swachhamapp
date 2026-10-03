import React from 'react';
import { View, Text, TouchableOpacity, ActivityIndicator, StyleSheet } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { COLORS, SPACING, TYPOGRAPHY, BORDER_RADIUS } from '../../constants/theme';
import { ChatOrderDraft, ChatOrderStep, ChatDraftLine } from '../../services/chatApi';

/**
 * THE ORDER BEING BUILT, under the conversation.
 *
 * Shows only the question that is outstanding, which the server decides and
 * sends as `step` -- so the app never has to work out what to ask next, and
 * the two can never disagree about whether an order is ready.
 *
 * NO PRICE APPEARS HERE, and none can: the draft this renders has no price
 * field on it. The amount is resolved on the server when the order is placed
 * and is never sent to the app, so there is nothing to leak by accident.
 *
 * A SERVICE IS ASKED ABOUT ONLY WHEN THERE IS A CHOICE. An item with one
 * service arrives already settled and shows as a plain line; the radios
 * appear for the items that genuinely have two.
 */

interface Props {
  draft: ChatOrderDraft;
  step: ChatOrderStep;
  /** Lines still waiting on a service, in the order to ask about them. */
  pending: ChatDraftLine[];
  busy: boolean;
  /** Answer a question by tapping, which goes through the same parser. */
  onAnswer: (text: string) => void;
  onConfirm: () => void;
  onCancel: () => void;
}

export default function ChatOrderPanel({
  draft, step, pending, busy, onAnswer, onConfirm, onCancel,
}: Props) {
  const ready = step === 'summary';

  return (
    <View style={styles.card}>
      <View style={styles.headRow}>
        <Ionicons name="receipt-outline" size={16} color={COLORS.PrimaryDark} />
        <Text style={styles.head}>Your order</Text>
        <TouchableOpacity
          onPress={onCancel}
          disabled={busy}
          accessibilityRole="button"
          accessibilityLabel="Discard this order"
        >
          <Text style={styles.discard}>Discard</Text>
        </TouchableOpacity>
      </View>

      {/* ---- THE LINES ---- */}
      {draft.lines.map((line) => (
        <View key={line.item_id} style={styles.line}>
          <Text style={styles.lineTitle}>
            {line.item_name} — Quantity: {line.quantity}
          </Text>
          {line.service_name ? (
            <Text style={styles.lineMeta}>Service: {line.service_name}</Text>
          ) : (
            <>
              <Text style={styles.ask}>Select service for {line.item_name}</Text>
              {line.service_options.map((option) => (
                <Radio
                  key={option.code}
                  label={option.name}
                  selected={false}
                  disabled={busy}
                  onPress={() => onAnswer(option.name)}
                />
              ))}
            </>
          )}
        </View>
      ))}

      {/* ---- LAUNDRY TYPE ---- */}
      {draft.laundry_type || step === 'laundry_type' ? (
        <View style={styles.block}>
          <Text style={styles.ask}>Laundry Type</Text>
          <Radio
            label="Guest Laundry"
            selected={draft.laundry_type === 'guest'}
            disabled={busy}
            onPress={() => onAnswer('Guest Laundry')}
          />
          <Radio
            label="Hotel Laundry"
            selected={draft.laundry_type === 'hotel'}
            disabled={busy}
            onPress={() => onAnswer('Hotel Laundry')}
          />
        </View>
      ) : null}

      {/* ---- GUEST DETAIL ----
          A guest order says which room it came from, or that it is staff
          laundry. The ordering screen asks the same thing. */}
      {step === 'guest_detail' ? (
        <View style={styles.block}>
          <Text style={styles.ask}>Who is it for?</Text>
          <Radio label="Staff Laundry" selected={false} disabled={busy}
            onPress={() => onAnswer('Staff Laundry')} />
          <Text style={styles.hint}>
            For a room, type the room number, e.g. “Room 204”.
          </Text>
        </View>
      ) : draft.guest_for ? (
        <Text style={styles.lineMeta}>
          {draft.guest_for === 'ROOM' ? `Room: ${draft.guest_room_number}` : 'Staff Laundry'}
        </Text>
      ) : null}

      {/* ---- ORDER TYPE ---- */}
      {draft.order_type || step === 'order_type' ? (
        <View style={styles.block}>
          <Text style={styles.ask}>Order Type</Text>
          <Radio
            label="Regular Order"
            selected={draft.order_type === 'standard'}
            disabled={busy}
            onPress={() => onAnswer('Regular Order')}
          />
          <Radio
            label="Quick Order (Rate 2X)"
            selected={draft.order_type === 'quick'}
            disabled={busy}
            onPress={() => onAnswer('Quick Order')}
          />
        </View>
      ) : null}

      {/* ---- CONFIRM ----
          Shown only once nothing is outstanding. Disabled the moment it is
          pressed, so a second tap cannot start a second order. */}
      {ready ? (
        <TouchableOpacity
          style={[styles.confirm, busy && styles.confirmBusy]}
          onPress={onConfirm}
          disabled={busy}
          activeOpacity={0.85}
          accessibilityRole="button"
          accessibilityLabel="Confirm this order"
        >
          {busy ? (
            <ActivityIndicator size="small" color={COLORS.Surface} />
          ) : (
            <Text style={styles.confirmText}>Confirm Order</Text>
          )}
        </TouchableOpacity>
      ) : null}
    </View>
  );
}

function Radio({
  label, selected, disabled, onPress,
}: {
  label: string;
  selected: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <TouchableOpacity
      style={styles.radioRow}
      onPress={onPress}
      disabled={disabled}
      activeOpacity={0.7}
      accessibilityRole="radio"
      accessibilityState={{ selected, disabled }}
      accessibilityLabel={label}
    >
      <Ionicons
        name={selected ? 'radio-button-on' : 'radio-button-off'}
        size={18}
        color={selected ? COLORS.Primary : COLORS.TextSecondary}
      />
      <Text style={[styles.radioText, selected && styles.radioTextOn]}>{label}</Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: COLORS.Surface,
    borderRadius: BORDER_RADIUS.md,
    borderWidth: 1,
    borderColor: COLORS.Border,
    padding: SPACING.md,
    marginHorizontal: SPACING.md,
    marginBottom: SPACING.sm,
    gap: 6,
  },
  headRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  head: {
    flex: 1,
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: 13,
    fontWeight: '700',
    color: COLORS.PrimaryDark,
  },
  discard: { fontFamily: TYPOGRAPHY.fontFamily, fontSize: 12, color: COLORS.TextSecondary },
  line: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: COLORS.Border,
    paddingTop: 6,
  },
  lineTitle: {
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.TextPrimary,
  },
  lineMeta: { fontFamily: TYPOGRAPHY.fontFamily, fontSize: 12, color: COLORS.TextSecondary },
  block: { marginTop: 4 },
  ask: {
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.TextPrimary,
    marginTop: 4,
    marginBottom: 2,
  },
  hint: { fontFamily: TYPOGRAPHY.fontFamily, fontSize: 11, color: COLORS.TextSecondary },
  radioRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4 },
  radioText: { fontFamily: TYPOGRAPHY.fontFamily, fontSize: 13, color: COLORS.TextPrimary },
  radioTextOn: { fontWeight: '700', color: COLORS.PrimaryDark },
  confirm: {
    marginTop: SPACING.sm,
    backgroundColor: COLORS.Primary,
    borderRadius: BORDER_RADIUS.sm,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  confirmBusy: { opacity: 0.7 },
  confirmText: {
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.Surface,
  },
});
