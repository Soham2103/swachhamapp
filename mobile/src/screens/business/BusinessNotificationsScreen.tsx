import React, { useCallback, useEffect, useState } from 'react';
import {
  View, Text, FlatList, StyleSheet, ActivityIndicator, RefreshControl, TouchableOpacity,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useNavigation } from '@react-navigation/native';
import { Ionicons } from '@expo/vector-icons';
import { COLORS, SPACING, TYPOGRAPHY, BORDER_RADIUS } from '../../constants/theme';
import BusinessHeader from '../../components/business/BusinessHeader';
import businessDoorApi, { BusinessMessage } from '../../services/businessDoorApi';

/**
 * EVERYTHING THE WORKFLOW HAS TOLD THIS BUSINESS, in one place.
 *
 * The same messages that arrive as push notifications: the pickup being
 * scheduled, a rider accepting it, the handover code, the laundry reaching
 * the facility, being ready, going out for delivery. They were already
 * being written and were already readable -- underneath the pickup
 * approvals, on a screen about something else. This is them on their own,
 * behind the bell.
 *
 * READ ON ARRIVAL. Opening the list is what reading it means, so the unread
 * mark is cleared as the screen loads and the bell's badge is right by the
 * time the operator goes back. The rows keep their unread styling for this
 * visit, so what is new is still visible while it is being read.
 *
 * IT POLLS NOTHING. The app has no socket client, and a notification screen
 * that refetched on a timer would fight the list the operator is reading.
 * Pull to refresh, and the screen reloads on every focus.
 */

/** The icon and heading for each kind of message the workflow sends. */
const KIND: Record<string, { icon: any; title: string }> = {
  ORDER_PLACED: { icon: 'receipt-outline', title: 'Order received' },
  PICKUP_SCHEDULED: { icon: 'calendar-outline', title: 'Pickup scheduled' },
  PICKUP_ASSIGNED: { icon: 'bicycle-outline', title: 'Rider assigned' },
  RIDER_ACCEPTED_PICKUP: { icon: 'bicycle-outline', title: 'Rider assigned' },
  RIDER_ACCEPTED_DELIVERY: { icon: 'bicycle-outline', title: 'Rider assigned' },
  RIDER_ARRIVED: { icon: 'location-outline', title: 'Rider at your door' },
  PICKUP_COMPLETED: { icon: 'checkmark-done-outline', title: 'Collected' },
  PRODUCTION_STARTED: { icon: 'business-outline', title: 'Received at our facility' },
  ORDER_STATUS_UPDATE: { icon: 'information-circle-outline', title: 'Order update' },
  ORDER_READY: { icon: 'sparkles-outline', title: 'Ready' },
  OUT_FOR_DELIVERY: { icon: 'cube-outline', title: 'Out for delivery' },
  DELIVERED: { icon: 'checkmark-circle-outline', title: 'Delivered' },
  DOOR_CHECKED: { icon: 'clipboard-outline', title: 'Pickup check' },
  DOOR_UNCOUNTED_AGREED: { icon: 'clipboard-outline', title: 'Pickup check' },
  TICKET_UPDATE: { icon: 'help-circle-outline', title: 'Support ticket' },
};

/** A type with no entry above is still shown, just without a nicer name. */
function kindOf(type: string) {
  return (
    KIND[type] || {
      icon: 'notifications-outline',
      title: String(type || '').replace(/_/g, ' ').toLowerCase(),
    }
  );
}

/** "4 Oct, 3:48 pm" — short, and in the phone's own locale. */
function whenOf(value: string): string {
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) return '';
  return at.toLocaleString(undefined, {
    day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit',
  });
}

export default function BusinessNotificationsScreen() {
  const navigation = useNavigation<any>();
  const [messages, setMessages] = useState<BusinessMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setError('');
    try {
      const response = await businessDoorApi.getMessages();
      setMessages(response.data || []);
      /*
       * Marked read AFTER the list is in hand, so a failed read does not
       * clear the badge for messages nobody saw. Its own failure is
       * swallowed: the list is on screen, and an uncleared badge is a far
       * smaller problem than an error over one.
       */
      void businessDoorApi.markMessagesRead().catch(() => undefined);
    } catch (e: any) {
      setError(
        e?.response?.data?.message || 'Could not load your notifications. Pull down to try again.'
      );
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const renderItem = ({ item }: { item: BusinessMessage }) => {
    const kind = kindOf(item.type);
    return (
      <View style={[styles.row, !item.is_read && styles.rowUnread]}>
        <View style={[styles.icon, !item.is_read && styles.iconUnread]}>
          <Ionicons
            name={kind.icon}
            size={18}
            color={item.is_read ? COLORS.TextSecondary : COLORS.PrimaryDark}
          />
        </View>
        <View style={styles.body}>
          <View style={styles.titleRow}>
            <Text style={[styles.title, !item.is_read && styles.titleUnread]} numberOfLines={1}>
              {kind.title}
            </Text>
            <Text style={styles.when}>{whenOf(item.created_at)}</Text>
          </View>
          <Text style={styles.text}>{item.body}</Text>
          {/* The order it belongs to, so a message can be acted on. Tapping
              opens that order rather than leaving the reader to find it. */}
          {item.order_number ? (
            <TouchableOpacity
              onPress={() =>
                item.order_id
                  ? navigation.navigate('BusinessOrderDetails', { orderId: String(item.order_id) })
                  : undefined
              }
              disabled={!item.order_id}
              accessibilityRole={item.order_id ? 'button' : undefined}
              accessibilityLabel={`Open order ${item.order_number}`}
            >
              <Text style={styles.order}>{item.order_number}</Text>
            </TouchableOpacity>
          ) : null}
        </View>
      </View>
    );
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <BusinessHeader title="Notifications" onBack={() => navigation.goBack()} />

      {loading ? (
        <ActivityIndicator style={{ marginTop: SPACING.xl }} color={COLORS.Primary} />
      ) : (
        <FlatList
          data={messages}
          keyExtractor={(item) => String(item.id)}
          renderItem={renderItem}
          contentContainerStyle={styles.list}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => { setRefreshing(true); void load(); }}
              tintColor={COLORS.Primary}
            />
          }
          ListEmptyComponent={
            <View style={styles.empty}>
              <Ionicons name="notifications-off-outline" size={28} color={COLORS.TextSecondary} />
              <Text style={styles.emptyText}>
                {error || 'Nothing yet. Updates about your orders will appear here.'}
              </Text>
            </View>
          }
        />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: COLORS.Background },
  list: { padding: SPACING.md, paddingBottom: SPACING.xl, gap: SPACING.sm },
  row: {
    flexDirection: 'row',
    gap: SPACING.sm,
    backgroundColor: COLORS.Surface,
    borderRadius: BORDER_RADIUS.md,
    borderWidth: 1,
    borderColor: COLORS.Border,
    padding: SPACING.md,
  },
  /* Unread reads as unread at a glance: a tinted card and a weighted title,
     no separate dot to look for. */
  rowUnread: { borderColor: COLORS.Primary, backgroundColor: COLORS.Accent },
  icon: {
    width: 34, height: 34, borderRadius: 17,
    alignItems: 'center', justifyContent: 'center',
    backgroundColor: COLORS.Background,
  },
  iconUnread: { backgroundColor: COLORS.Surface },
  body: { flex: 1, gap: 2 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: SPACING.xs },
  title: {
    flex: 1,
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: 13,
    color: COLORS.TextPrimary,
  },
  titleUnread: { fontWeight: '700', color: COLORS.PrimaryDark },
  when: { fontFamily: TYPOGRAPHY.fontFamily, fontSize: 11, color: COLORS.TextSecondary },
  text: { fontFamily: TYPOGRAPHY.fontFamily, fontSize: 13, color: COLORS.TextPrimary, lineHeight: 19 },
  order: {
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.Primary,
    marginTop: 2,
  },
  empty: { alignItems: 'center', gap: SPACING.sm, paddingTop: SPACING.xl },
  emptyText: {
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: 13,
    color: COLORS.TextSecondary,
    textAlign: 'center',
    paddingHorizontal: SPACING.lg,
  },
});
