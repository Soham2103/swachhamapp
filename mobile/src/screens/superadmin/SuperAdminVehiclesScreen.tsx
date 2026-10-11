import React, { useCallback, useState } from 'react';
import {
  View, Text, ScrollView, TouchableOpacity, ActivityIndicator, TextInput, RefreshControl,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect } from '@react-navigation/native';
import { Ionicons } from '@expo/vector-icons';
import { COLORS, SPACING } from '../../constants/theme';
import { sa } from './styles';
import superAdminApi, { VehicleProfile } from '../../services/superAdminApi';
import { extractErrorMessage } from '../../services/api';
import { daysUntil, dmy } from './vehicleShared';

/**
 * VEHICLE INFORMATION — the register.
 *
 *   New   register a vehicle (the form, empty).
 *   Edit  find a vehicle in the list below and open it in the form.
 *
 * Tapping a vehicle otherwise opens its profile, which has its own Edit.
 */
export default function SuperAdminVehiclesScreen({ navigation }: any) {
  const [vehicles, setVehicles] = useState<VehicleProfile[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  /** Edit was tapped: the next vehicle chosen opens in the form. */
  const [picking, setPicking] = useState(false);

  const load = useCallback(async (q: string) => {
    setError('');
    try {
      setVehicles(await superAdminApi.listVehicles(q.trim() || undefined));
    } catch (e: any) {
      setError(extractErrorMessage(e, 'Could not load the vehicles.'));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  // Fresh every time the screen is shown, so a save made elsewhere appears.
  useFocusEffect(useCallback(() => { void load(search); }, [load])); // eslint-disable-line react-hooks/exhaustive-deps

  const open = (v: VehicleProfile) => {
    if (picking) {
      setPicking(false);
      navigation.navigate('SuperAdminVehicleForm', { vehicleId: v.id });
    } else {
      navigation.navigate('SuperAdminVehicleProfile', { vehicleId: v.id });
    }
  };

  /** The nearest of the three expiry dates, for the list line. */
  const nearest = (v: VehicleProfile) => {
    const all = [
      { label: 'PUC', date: v.puc_valid_until },
      { label: 'Fitness', date: v.fitness_valid_until },
      { label: 'Tax', date: v.tax_valid_until },
    ].sort((a, b) => a.date.localeCompare(b.date));
    return all[0];
  };

  return (
    <SafeAreaView style={sa.container} edges={['top']}>
      <View style={sa.header}>
        <TouchableOpacity style={sa.iconBtn} onPress={() => navigation.goBack()} accessibilityLabel="Back">
          <Ionicons name="arrow-back" size={22} color={COLORS.TextPrimary} />
        </TouchableOpacity>
        <Text style={[sa.headerTitle, sa.flex]}>Vehicle Information</Text>
      </View>

      <ScrollView
        contentContainerStyle={sa.scroll}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load(search); }} />
        }
      >
        {/* ---- The two options ---- */}
        <View style={{ flexDirection: 'row', gap: SPACING.sm }}>
          <TouchableOpacity
            style={[sa.button, { flex: 1, flexDirection: 'row', gap: 6 }]}
            onPress={() => { setPicking(false); navigation.navigate('SuperAdminVehicleForm', {}); }}
            accessibilityRole="button"
            accessibilityLabel="New vehicle"
          >
            <Ionicons name="add-circle-outline" size={18} color={COLORS.Surface} />
            <Text style={sa.buttonText}>New</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[sa.buttonGhost, { flex: 1, marginTop: 0, flexDirection: 'row', gap: 6 }, picking && { borderColor: COLORS.Primary }]}
            onPress={() => setPicking((p) => !p)}
            accessibilityRole="button"
            accessibilityLabel="Edit a vehicle"
          >
            <Ionicons name="create-outline" size={18} color={COLORS.Primary} />
            <Text style={sa.buttonGhostText}>{picking ? 'Cancel Edit' : 'Edit'}</Text>
          </TouchableOpacity>
        </View>

        {picking ? (
          <Text style={[sa.cardMeta, { marginTop: SPACING.sm, color: COLORS.Primary, fontWeight: '700' }]}>
            Find the vehicle below and tap it to edit.
          </Text>
        ) : null}

        {/* ---- Find ---- */}
        <TextInput
          style={[sa.input, { marginTop: SPACING.md }]}
          value={search}
          onChangeText={setSearch}
          onSubmitEditing={() => { setLoading(true); void load(search); }}
          returnKeyType="search"
          placeholder="Search by registration number or rider"
          placeholderTextColor={COLORS.TextSecondary}
          autoCapitalize="characters"
          autoCorrect={false}
        />

        {!!error && (
          <View style={[sa.errorBox, { marginTop: SPACING.sm }]}>
            <Ionicons name="alert-circle-outline" size={16} color={COLORS.Error} />
            <Text style={sa.errorText}>{error}</Text>
          </View>
        )}

        {loading ? (
          <ActivityIndicator style={{ marginTop: SPACING.xl }} color={COLORS.Primary} />
        ) : vehicles.length === 0 ? (
          <Text style={[sa.empty, { marginTop: SPACING.lg }]}>
            {search.trim() ? 'No vehicle matches that.' : 'No vehicles registered yet. Tap New to add one.'}
          </Text>
        ) : (
          <View style={{ marginTop: SPACING.sm }}>
            {vehicles.map((v) => {
              const soon = nearest(v);
              const left = daysUntil(soon.date);
              const tone = left < 0 ? COLORS.Error : left <= 10 ? COLORS.Warning : COLORS.TextSecondary;
              return (
                <TouchableOpacity
                  key={v.id}
                  style={[sa.card, { flexDirection: 'row', alignItems: 'center', gap: SPACING.md }]}
                  onPress={() => open(v)}
                  accessibilityRole="button"
                  accessibilityLabel={`${picking ? 'Edit' : 'Open'} ${v.registration_number}`}
                >
                  <Ionicons name="car-outline" size={24} color={COLORS.Primary} />
                  <View style={sa.flex}>
                    <Text style={sa.cardTitle}>{v.registration_number}</Text>
                    <Text style={sa.cardMeta}>
                      {v.riders.length === 0
                        ? 'No rider assigned'
                        : v.riders.length === 1
                          ? `Rider: ${v.riders[0].name || v.riders[0].mobile_number}`
                          : `${v.riders.length} riders assigned`}
                    </Text>
                    <Text style={[sa.cardMeta, { color: tone }]}>
                      {left < 0 ? `${soon.label} expired ${dmy(soon.date)}` : `${soon.label} valid till ${dmy(soon.date)}`}
                    </Text>
                  </View>
                  <Ionicons
                    name={picking ? 'create-outline' : 'chevron-forward'}
                    size={18}
                    color={picking ? COLORS.Primary : COLORS.TextSecondary}
                  />
                </TouchableOpacity>
              );
            })}
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}
