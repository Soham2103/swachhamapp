import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { COLORS, SPACING, TYPOGRAPHY } from '../../constants/theme';
import { formatDayMonthIST, formatClockIST } from '../../utils/istDates';

/**
 * WHEN AN ORDER IS DUE, both legs, on a rider's card.
 *
 * A rider was shown where to go and who to ask for but never WHEN the order
 * was promised. On a pickup that is the appointment the customer was given; on
 * a delivery it is the window they are waiting in — and knowing the return leg
 * is due tomorrow morning is what decides whether a late collection can wait.
 *
 * ONE COMPONENT for the offer card, the held card, the job card and the job
 * detail screen, because the four read the same four fields off the same
 * payload and the rider must not meet the same appointment worded four ways.
 *
 * THE TWO LEGS ARE NOT THE SAME SHAPE, and are deliberately not forced to be:
 *
 *   PICKUP   is a MOMENT — "8:00 PM" — because a Manager assigns a time, not
 *            a window. That is the appointment the customer was told.
 *   DELIVERY is a two-hour SLOT — "9:00 AM – 11:00 AM" — because that is what
 *            is booked, and narrowing it to its start would promise the
 *            customer something nobody agreed to.
 *
 * WHAT IS MISSING IS SAID, not hidden. Most orders have no delivery booked
 * when the rider sees them — it is arranged once the laundry has been counted
 * — and a card that simply omitted the line would read as though a delivery
 * had been arranged and withheld. "Not scheduled yet" is the true state.
 *
 * A LEG WITH NO DATE SHOWS NOTHING AT ALL, rather than a time on an unknown
 * day: an order still waiting for a Manager has no pickup, and inventing a
 * day for it would be worse than the silence. The dates are formatted through
 * `istDates` for the same reason every other screen does — the device's locale
 * must not decide how an Indian collection date reads.
 */

interface Props {
  pickupDate: string | null | undefined;
  pickupTime: string | null | undefined;
  deliveryDate: string | null | undefined;
  deliveryTimeStart: string | null | undefined;
  deliveryTimeEnd: string | null | undefined;
  /**
   * `compact` is one line per leg at the size of a card's meta text, for a
   * list. `full` is the taller pair on the job detail screen.
   */
  variant?: 'compact' | 'full';
}

/** "4 Oct, 8:00 PM", or '' when either half is missing. */
function moment(dateKey: string | null | undefined, time: string | null | undefined): string {
  if (!dateKey) return '';
  const day = formatDayMonthIST(String(dateKey).slice(0, 10));
  const clock = formatClockIST(time);
  if (!day || day.includes('undefined')) return '';
  return clock ? `${day}, ${clock}` : day;
}

/**
 * "4 Oct, 9:00 AM – 11:00 AM", collapsing to a moment if only one end is
 * stored. Not called `window` — that name is taken, and shadowing it inside a
 * module is the kind of thing that reads fine until something else in the file
 * needs the real one.
 */
function slotWindow(
  dateKey: string | null | undefined,
  start: string | null | undefined,
  end: string | null | undefined
): string {
  if (!dateKey) return '';
  const day = formatDayMonthIST(String(dateKey).slice(0, 10));
  if (!day || day.includes('undefined')) return '';

  const from = formatClockIST(start);
  const to = formatClockIST(end);
  if (from && to) return `${day}, ${from} – ${to}`;
  // An end with no start, or neither: the day is still worth saying.
  return from || to ? `${day}, ${from || to}` : day;
}

export default function JobScheduleLine({
  pickupDate,
  pickupTime,
  deliveryDate,
  deliveryTimeStart,
  deliveryTimeEnd,
  variant = 'compact',
}: Props) {
  const pickup = moment(pickupDate, pickupTime);
  const delivery = slotWindow(deliveryDate, deliveryTimeStart, deliveryTimeEnd);

  // Nothing arranged on either leg: no heading, no two "not scheduled" rows
  // telling the rider nothing twice.
  if (!pickup && !delivery) return null;

  const text = variant === 'full' ? styles.textFull : styles.text;

  return (
    <View style={variant === 'full' ? styles.containerFull : styles.container}>
      {pickup ? (
        <View style={styles.row}>
          <Ionicons
            name="arrow-up-circle-outline"
            size={variant === 'full' ? 16 : 13}
            color={COLORS.TextSecondary}
          />
          <Text style={text} numberOfLines={1} accessibilityLabel={`Pickup ${pickup}`}>
            Pickup {pickup}
          </Text>
        </View>
      ) : null}

      <View style={styles.row}>
        <Ionicons
          name="arrow-down-circle-outline"
          size={variant === 'full' ? 16 : 13}
          color={COLORS.TextSecondary}
        />
        <Text
          style={[text, !delivery && styles.textMuted]}
          numberOfLines={1}
          accessibilityLabel={
            delivery ? `Delivery ${delivery}` : 'Delivery not scheduled yet'
          }
        >
          {delivery ? `Delivery ${delivery}` : 'Delivery not scheduled yet'}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: 1, marginTop: 3 },
  containerFull: { gap: SPACING.xs, marginTop: SPACING.xs },
  row: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  text: {
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: TYPOGRAPHY.sizes.xs,
    fontWeight: '600',
    color: COLORS.TextSecondary,
    flexShrink: 1,
  },
  textFull: {
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: TYPOGRAPHY.sizes.sm,
    fontWeight: '700',
    color: COLORS.TextPrimary,
    flexShrink: 1,
  },
  /* A leg nobody has booked reads lighter than one that is arranged, so the
     two are not mistaken for each other at a glance. */
  textMuted: { fontWeight: '500', fontStyle: 'italic', color: COLORS.TextSecondary },
});
