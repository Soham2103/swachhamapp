import React, { useCallback, useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { useFocusEffect } from '@react-navigation/native';
import { Ionicons } from '@expo/vector-icons';
import { COLORS, TYPOGRAPHY } from '../../constants/theme';
import businessDoorApi from '../../services/businessDoorApi';

/**
 * THE WAY IN TO A BUSINESS'S NOTIFICATIONS.
 *
 * Every message the workflow sends a hotel -- the pickup being scheduled, a
 * rider accepting, the handover code, the laundry reaching the facility,
 * being ready, going out -- is written to its message list. Until now the
 * only way to that list was a clipboard icon on the Orders screen that is
 * labelled for pickup approvals, with the messages underneath them: nobody
 * looking for "my notifications" would think to tap it. A push that was
 * dismissed was effectively gone.
 *
 * So the bell is HERE, in the shared header, which puts it on every Business
 * screen without each one having to remember to add it.
 *
 * THE COUNT IS POLLED, NOT PUSHED. The app has no socket client, which is
 * the same reason the ticket screens poll; `useFocusEffect` re-reads it
 * whenever a screen comes back into view, so the badge is right after
 * reading the list and after anything that sends a new message.
 *
 * A FAILED READ SHOWS NOTHING RATHER THAN A ZERO. A badge that says 0
 * because the network was down is a lie about the inbox; no badge is
 * honest, and the next focus corrects it.
 */
export default function BusinessNotificationBell() {
  const navigation = useNavigation<any>();
  const [unread, setUnread] = useState<number | null>(null);

  useFocusEffect(
    useCallback(() => {
      let alive = true;
      businessDoorApi
        .getInboxCounts()
        .then((response) => {
          if (!alive) return;
          const count = Number(response.data?.unread_messages ?? 0);
          setUnread(Number.isFinite(count) ? count : null);
        })
        .catch(() => {
          if (alive) setUnread(null);
        });
      return () => {
        alive = false;
      };
    }, [])
  );

  const badge = unread && unread > 0 ? (unread > 99 ? '99+' : String(unread)) : null;

  return (
    <TouchableOpacity
      style={styles.button}
      onPress={() => navigation.navigate('BusinessNotifications')}
      activeOpacity={0.85}
      accessibilityRole="button"
      accessibilityLabel={
        badge ? `Notifications, ${unread} unread` : 'Notifications'
      }
    >
      <Ionicons name="notifications-outline" size={20} color={COLORS.Primary} />
      {badge ? (
        <View style={styles.badge}>
          <Text style={styles.badgeText}>{badge}</Text>
        </View>
      ) : null}
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  button: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: COLORS.Accent,
  },
  /* Sits on the bell's shoulder, clear of the glyph. */
  badge: {
    position: 'absolute',
    top: 2,
    right: 2,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    paddingHorizontal: 4,
    backgroundColor: COLORS.Error,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: {
    color: '#FFFFFF',
    fontSize: 10,
    fontWeight: '700',
    fontFamily: TYPOGRAPHY.fontFamily,
  },
});
