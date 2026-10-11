import React, { useCallback, useState } from 'react';
import {
  View, Text, ScrollView, TouchableOpacity, ActivityIndicator, RefreshControl,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect } from '@react-navigation/native';
import { Ionicons } from '@expo/vector-icons';
import { COLORS, SPACING } from '../../constants/theme';
import { sa } from './styles';
import superAdminApi, { VehicleNotification } from '../../services/superAdminApi';
import { extractErrorMessage } from '../../services/api';

/**
 * NOTIFICATIONS — the Super Admin's notification centre.
 *
 * Today it holds the vehicle document-expiry notices: PUC, fitness and tax,
 * 10 days before each expires. Unread ones are marked; tapping one marks it
 * read and opens that vehicle's profile.
 */
export default function SuperAdminNotificationsScreen({ navigation }: any) {
  const [items, setItems] = useState<VehicleNotification[]>([]);
  const [unread, setUnread] = useState(0);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setError('');
    try {
      const data = await superAdminApi.getVehicleNotifications();
      setItems(data.notifications);
      setUnread(data.unread);
    } catch (e: any) {
      setError(extractErrorMessage(e, 'Could not load the notifications.'));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const open = async (n: VehicleNotification) => {
    if (!n.is_read) {
      setItems((list) => list.map((x) => (x.id === n.id ? { ...x, is_read: true } : x)));
      setUnread((u) => Math.max(0, u - 1));
      void superAdminApi.markVehicleNotificationsRead([n.id]).catch(() => undefined);
    }
    navigation.navigate('SuperAdminVehicleProfile', { vehicleId: n.vehicle_id });
  };

  const markAll = async () => {
    try {
      await superAdminApi.markVehicleNotificationsRead();
      setItems((list) => list.map((x) => ({ ...x, is_read: true })));
      setUnread(0);
    } catch (e: any) {
      setError(extractErrorMessage(e, 'Could not mark them read.'));
    }
  };

  return (
    <SafeAreaView style={sa.container} edges={['top']}>
      <View style={sa.header}>
        <TouchableOpacity style={sa.iconBtn} onPress={() => navigation.goBack()} accessibilityLabel="Back">
          <Ionicons name="arrow-back" size={22} color={COLORS.TextPrimary} />
        </TouchableOpacity>
        <Text style={[sa.headerTitle, sa.flex]}>Notifications</Text>
        {unread > 0 ? (
          <TouchableOpacity onPress={() => void markAll()} accessibilityRole="button" style={{ padding: 8 }}>
            <Text style={{ color: COLORS.Primary, fontWeight: '700' }}>Mark all read</Text>
          </TouchableOpacity>
        ) : null}
      </View>

      <ScrollView
        contentContainerStyle={sa.scroll}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(); }} />}
      >
        {!!error && (
          <View style={sa.errorBox}>
            <Ionicons name="alert-circle-outline" size={16} color={COLORS.Error} />
            <Text style={sa.errorText}>{error}</Text>
          </View>
        )}
        {loading ? (
          <ActivityIndicator style={{ marginTop: SPACING.xl }} color={COLORS.Primary} />
        ) : items.length === 0 ? (
          <Text style={[sa.empty, { marginTop: SPACING.lg }]}>No notifications yet.</Text>
        ) : (
          items.map((n) => (
            <TouchableOpacity
              key={n.id}
              style={[
                sa.card,
                { flexDirection: 'row', gap: SPACING.sm, alignItems: 'flex-start' },
                !n.is_read && { borderColor: COLORS.Warning, backgroundColor: '#FFF9F0' },
              ]}
              onPress={() => void open(n)}
              accessibilityRole="button"
              accessibilityLabel={n.title}
            >
              <Ionicons
                name={n.doc_type === 'PUC' ? 'leaf-outline' : n.doc_type === 'FITNESS' ? 'construct-outline' : 'cash-outline'}
                size={22}
                color={n.is_read ? COLORS.TextSecondary : COLORS.Warning}
              />
              <View style={sa.flex}>
                <Text style={[sa.cardTitle, !n.is_read && { fontWeight: '800' }]}>{n.title}</Text>
                <Text style={sa.cardMeta}>{n.body}</Text>
              </View>
              {!n.is_read ? (
                <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: COLORS.Warning, marginTop: 4 }} />
              ) : null}
            </TouchableOpacity>
          ))
        )}
      </ScrollView>
    </SafeAreaView>
  );
}
