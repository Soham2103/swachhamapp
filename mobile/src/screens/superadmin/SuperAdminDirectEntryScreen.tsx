import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TextInput,
  TouchableOpacity,
  ScrollView,
  ActivityIndicator,
  Alert,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useNavigation, useFocusEffect } from '@react-navigation/native';

import { COLORS, SPACING, TYPOGRAPHY, BORDER_RADIUS } from '../../constants/theme';
import superAdminApi, {
  BusinessCompletenessRow,
  BusinessPrice,
  LaundryTypeValue,
} from '../../services/superAdminApi';
import { extractErrorMessage } from '../../services/api';
import SorterCalendar from '../../components/sorter/SorterCalendar';
import {
  todayIST,
  formatClockIST,
  formatLongDateIST,
} from '../../utils/istDates';

/**
 * DIRECT ENTRY BY ADMIN.
 *
 * A backdated order typed in at the counter, rather than uploaded as a
 * spreadsheet. It is the screen half of `directEntry.service` on the server,
 * and it creates a NORMAL order -- the invoice, the Order Summary and every
 * report pick it up because they already read `orders` and `order_items`.
 *
 * WHY IT READS THE PRICE LIST RATHER THAN THE CATALOGUE.
 *
 * `getBusinessPrices` returns ONE ROW PER (item, service) for the chosen
 * business, each with the rate that an order would actually be charged. The
 * plain catalogue would give items without telling us what this business
 * pays, and the admin would be choosing blind. Grouping those rows by item
 * gives exactly the card the business side shows: an item, its services, and
 * one quantity box.
 *
 * THE ITEM CARD IS THE BUSINESS SIDE'S, DELIBERATELY REBUILT HERE. The card
 * in `BusinessItemsScreen` is inline markup rather than a shared component,
 * and pulling it out would mean editing a working ordering screen. The
 * layout, the single roomy quantity input and the stacked radio services are
 * reproduced; nothing in the business flow was touched.
 */

/** Regular and Express as the screen says them; `standard`/`quick` in the schema. */
const ORDER_TYPES: Array<{ value: 'standard' | 'quick'; label: string }> = [
  { value: 'standard', label: 'Regular' },
  { value: 'quick', label: 'Express' },
];

const LAUNDRY_TYPES: Array<{ value: LaundryTypeValue; label: string }> = [
  { value: 'hotel', label: 'Hotel Laundry' },
  { value: 'guest', label: 'Guest Laundry' },
];

/** One catalogue item, with every service this business is priced for. */
interface EntryItem {
  item_id: string;
  item_name: string;
  unit: string;
  category_name: string | null;
  services: Array<{ service_id: string; service_name: string; price: number }>;
}

/** The two units an entry line may be measured in. */
const ENTRY_UNITS = ['Nos', 'Kg'] as const;

/**
 * Which unit a card starts on.
 *
 * The catalogue still carries three spellings -- Nos, Piece and per piece --
 * and the last two are the same thing as Nos: a count of pieces. They are
 * folded into Nos so the card opens on the right chip instead of opening on
 * neither, and only a deliberate tap puts a line on Kg.
 */
function defaultUnitFor(itemUnit: string): string {
  return String(itemUnit ?? '').trim().toLowerCase() === 'kg' ? 'Kg' : 'Nos';
}

/**
 * "+ Add New Item", shown when the item wanted is not on the list.
 *
 * An item with no price for this business does not appear at all, so
 * without this there is nothing to tap and nothing explaining why. Styled
 * as a secondary action: it leaves the screen, and the common case is
 * entering an order rather than fixing the catalogue.
 */
function AddNewItemButton({ onPress }: { onPress: () => void }) {
  return (
    <TouchableOpacity
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 8,
        minHeight: 44,
        marginTop: SPACING.sm,
        paddingHorizontal: SPACING.md,
        borderRadius: BORDER_RADIUS.sm,
        borderWidth: 1.5,
        borderStyle: 'dashed',
        borderColor: COLORS.Primary,
        backgroundColor: COLORS.Surface,
      }}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel="Add a new item or price for this business"
      accessibilityHint="Opens this business's price list. The entry already typed is kept."
    >
      <Ionicons name="add-circle-outline" size={18} color={COLORS.Primary} />
      <Text style={{
        fontFamily: TYPOGRAPHY.fontFamily,
        fontSize: TYPOGRAPHY.sizes.sm,
        fontWeight: '700',
        color: COLORS.Primary,
      }}>
        Add New Item
      </Text>
    </TouchableOpacity>
  );
}

/** Half-hourly through the working day, as `HH:MM`. */
const TIME_OPTIONS: string[] = Array.from({ length: 33 }, (_, i) => {
  const minutes = 6 * 60 + i * 30; // 06:00 to 22:00
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
});

export default function SuperAdminDirectEntryScreen() {
  const navigation = useNavigation<any>();

  const [businesses, setBusinesses] = useState<BusinessCompletenessRow[]>([]);
  const [businessId, setBusinessId] = useState<string>('');
  const [pickerOpen, setPickerOpen] = useState(false);

  const [orderType, setOrderType] = useState<'standard' | 'quick'>('standard');
  const [laundryType, setLaundryType] = useState<LaundryTypeValue>('hotel');
  const [orderDate, setOrderDate] = useState<string>(todayIST());
  const [picking, setPicking] = useState(false);
  const [orderTime, setOrderTime] = useState<string>('12:00');

  const [items, setItems] = useState<EntryItem[]>([]);
  const [loadingItems, setLoadingItems] = useState(false);

  /** Per item: the typed quantity, and which service was chosen. */
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [chosenService, setChosenService] = useState<Record<string, string>>({});
  const [chosenUnit, setChosenUnit] = useState<Record<string, string>>({});

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const selectedBusiness = useMemo(
    () => businesses.find((b) => b.business_id === businessId) || null,
    [businesses, businessId]
  );

  useEffect(() => {
    superAdminApi
      .listBusinesses()
      .then(setBusinesses)
      .catch((e) => setError(extractErrorMessage(e, 'Could not load the business list.')));
  }, []);

  /*
   * The price list is re-read whenever the business OR the laundry type
   * changes: the two rates are priced separately, so a Guest entry must not
   * be built from Hotel rows. Quantities are cleared with it -- a quantity
   * typed against a rate that no longer applies is not a quantity we should
   * keep.
   */
  const loadItems = useCallback(async (preserveEntries = false) => {
    if (!businessId) {
      setItems([]);
      return;
    }
    setLoadingItems(true);
    setError('');
    /*
     * A FRESH LOAD CLEARS THE ENTRY; A REFRESH DOES NOT.
     *
     * Changing the business or the laundry type makes every typed quantity
     * meaningless -- they belong to a different price list -- so those
     * still start clean. Coming back from Price List Settings is the other
     * case: the operator went to add ONE missing item and expects the rest
     * of their entry to still be there.
     */
    if (!preserveEntries) {
      setQuantities({});
      setChosenService({});
      setChosenUnit({});
    }
    try {
      const rows: BusinessPrice[] = await superAdminApi.getBusinessPrices(businessId, laundryType);

      // One card per item; its priced services become that card's options.
      const byItem = new Map<string, EntryItem>();
      for (const row of rows) {
        if (row.effective_price === null || !row.service_id) continue;
        const existing = byItem.get(row.item_id);
        const service = {
          service_id: String(row.service_id),
          service_name: row.service_name || row.service_label,
          price: Number(row.effective_price),
        };
        if (existing) existing.services.push(service);
        else
          byItem.set(row.item_id, {
            item_id: row.item_id,
            item_name: row.item_name,
            unit: row.unit,
            category_name: row.parent_category_name || row.category_name,
            services: [service],
          });
      }
      const list = Array.from(byItem.values()).sort((a, b) => a.item_name.localeCompare(b.item_name));
      setItems(list);

      /*
       * An item with exactly one priced service has nothing to choose, so it
       * is chosen here and shown on the card as a plain line -- the rule the
       * business side applies, and what "use the service already stored"
       * means for the 39% of items that have only one.
       */
      const preset: Record<string, string> = {};
      const unitPreset: Record<string, string> = {};
      list.forEach((item) => {
        if (item.services.length === 1) preset[item.item_id] = item.services[0].service_id;
        unitPreset[item.item_id] = defaultUnitFor(item.unit);
      });

      if (preserveEntries) {
        /*
         * MERGE, DO NOT REPLACE. A choice the operator made wins over the
         * preset; an item that is no longer priced loses its entry, because
         * a quantity against an item the order can no longer contain would
         * be submitted as nothing or refused.
         */
        const live = new Set(list.map((item) => item.item_id));
        setChosenService((prev) => {
          const next = { ...preset };
          Object.entries(prev).forEach(([id, serviceId]) => {
            if (live.has(id)) next[id] = serviceId;
          });
          return next;
        });
        setQuantities((prev) => {
          const next: Record<string, string> = {};
          Object.entries(prev).forEach(([id, qty]) => {
            if (live.has(id)) next[id] = qty;
          });
          return next;
        });
        setChosenUnit((prev) => {
          const next = { ...unitPreset };
          Object.entries(prev).forEach(([id, unit]) => {
            if (live.has(id)) next[id] = unit;
          });
          return next;
        });
      } else {
        setChosenService(preset);
        setChosenUnit(unitPreset);
      }
    } catch (e: any) {
      setError(extractErrorMessage(e, 'Could not load this business’s items.'));
      setItems([]);
    } finally {
      setLoadingItems(false);
    }
  }, [businessId, laundryType]);

  useEffect(() => {
    loadItems();
  }, [loadItems]);

  /**
   * COMING BACK FROM PRICE LIST SETTINGS PICKS UP THE NEW ITEM.
   *
   * The screen stays mounted while Price List Settings is pushed over it,
   * so nothing is lost on its own -- but nothing is gained either, and the
   * item the operator just went and priced would not appear until they
   * changed business and back. This re-reads on return and PRESERVES the
   * entry, which is the whole point of going there mid-order.
   *
   * The first focus is skipped: the effect above has already loaded, and
   * re-reading immediately would be a second identical request.
   */
  /**
   * Opens THIS business's price list, at the rate being entered.
   *
   * Both are passed so the operator lands on the list they need rather than
   * on the business picker; the screen already reads `businessId` from its
   * route params and now reads the laundry type the same way.
   */
  const openPriceList = useCallback(() => {
    if (!businessId) return;
    navigation.navigate('SuperAdminBusinessPrices', { businessId, laundryType });
  }, [navigation, businessId, laundryType]);

  const firstFocus = useRef(true);
  useFocusEffect(
    useCallback(() => {
      if (firstFocus.current) {
        firstFocus.current = false;
        return;
      }
      if (businessId) void loadItems(true);
    }, [businessId, loadItems])
  );

  /** Digits only, so a quantity cannot arrive as "2a" or "-3". */
  const handleQuantity = (itemId: string, text: string) => {
    const digits = text.replace(/[^0-9]/g, '');
    setQuantities((prev) => ({ ...prev, [itemId]: digits }));
  };

  /** Only the lines with a quantity are part of the entry. */
  const enteredLines = useMemo(
    () =>
      items
        .map((item) => {
          const quantity = Number.parseInt(quantities[item.item_id] || '', 10);
          if (!Number.isFinite(quantity) || quantity < 1) return null;
          const serviceId = chosenService[item.item_id];
          const service = item.services.find((s) => s.service_id === serviceId);
          const unit = chosenUnit[item.item_id] || defaultUnitFor(item.unit);
          return { item, quantity, service: service || null, unit };
        })
        .filter(Boolean) as Array<{
        item: EntryItem;
        quantity: number;
        service: EntryItem['services'][0] | null;
        unit: string;
      }>,
    [items, quantities, chosenService, chosenUnit]
  );

  const totalPieces = enteredLines.reduce((sum, l) => sum + l.quantity, 0);
  const totalAmount = enteredLines.reduce(
    (sum, l) => sum + (l.service ? l.service.price * l.quantity : 0),
    0
  );

  const handleSubmit = async () => {
    if (submitting) return;
    setError('');

    if (!businessId) return setError('Select a business.');
    if (!orderDate) return setError('Select the order date.');
    if (orderDate > todayIST()) return setError('The order date cannot be in the future.');
    if (enteredLines.length === 0) return setError('Enter a quantity for at least one item.');

    // A quantity with no service chosen is the one mistake the card allows.
    const missing = enteredLines.find((l) => !l.service);
    if (missing) return setError(`Choose a service type for ${missing.item.item_name}.`);

    setSubmitting(true);
    try {
      const result = await superAdminApi.createDirectEntry(businessId, {
        order_date: orderDate,
        order_time: orderTime,
        laundry_type: laundryType,
        order_type: orderType,
        items: enteredLines.map((l) => ({
          item_id: l.item.item_id,
          service_id: l.service!.service_id,
          quantity: l.quantity,
          unit: l.unit,
        })),
      });

      Alert.alert(
        'Entry saved',
        `${result.order_number} created for ${result.business_name} ` +
          `on ${result.order_date}.\n\n${result.total_quantity} piece(s), INR ${result.total_amount.toFixed(2)}.`,
        [{ text: 'Done', onPress: () => navigation.goBack() }]
      );
    } catch (e: any) {
      setError(extractErrorMessage(e, 'Could not save the entry. Please try again.'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <TouchableOpacity onPress={() => navigation.goBack()} style={styles.backBtn}>
          <Ionicons name="arrow-back" size={22} color={COLORS.Surface} />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>Direct Entry By Admin</Text>
      </View>

      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        {/* ---- BUSINESS ---- */}
        <Text style={styles.label}>Hotel / Business</Text>
        <TouchableOpacity
          style={styles.select}
          onPress={() => setPickerOpen((v) => !v)}
          activeOpacity={0.7}
        >
          <Text style={selectedBusiness ? styles.selectText : styles.selectPlaceholder}>
            {selectedBusiness ? selectedBusiness.business_name : 'Select a business'}
          </Text>
          <Ionicons name={pickerOpen ? 'chevron-up' : 'chevron-down'} size={18} color={COLORS.TextSecondary} />
        </TouchableOpacity>

        {pickerOpen ? (
          <View style={styles.pickerList}>
            {businesses.map((b) => (
              <TouchableOpacity
                key={b.business_id}
                style={styles.pickerRow}
                onPress={() => {
                  setBusinessId(b.business_id);
                  setPickerOpen(false);
                }}
                activeOpacity={0.7}
              >
                <Ionicons
                  name={businessId === b.business_id ? 'radio-button-on' : 'radio-button-off'}
                  size={16}
                  color={businessId === b.business_id ? COLORS.Primary : COLORS.TextSecondary}
                />
                <Text style={styles.pickerRowText} numberOfLines={2}>{b.business_name}</Text>
              </TouchableOpacity>
            ))}
          </View>
        ) : null}

        {/* ---- ORDER TYPE ---- */}
        <Text style={styles.label}>Order Type</Text>
        <View style={styles.radioRow}>
          {ORDER_TYPES.map((t) => (
            <TouchableOpacity
              key={t.value}
              style={styles.radioOption}
              onPress={() => setOrderType(t.value)}
              activeOpacity={0.7}
              accessibilityRole="radio"
              accessibilityState={{ selected: orderType === t.value }}
            >
              <Ionicons
                name={orderType === t.value ? 'radio-button-on' : 'radio-button-off'}
                size={18}
                color={orderType === t.value ? COLORS.Primary : COLORS.TextSecondary}
              />
              <Text style={styles.radioText}>{t.label}</Text>
            </TouchableOpacity>
          ))}
        </View>

        {/* ---- LAUNDRY TYPE ----
            Not on the original request, but Hotel and Guest are PRICED
            SEPARATELY: without it there is no way to know which rate card the
            entry should be billed at. */}
        <Text style={styles.label}>Rate</Text>
        <View style={styles.radioRow}>
          {LAUNDRY_TYPES.map((t) => (
            <TouchableOpacity
              key={t.value}
              style={styles.radioOption}
              onPress={() => setLaundryType(t.value)}
              activeOpacity={0.7}
              accessibilityRole="radio"
              accessibilityState={{ selected: laundryType === t.value }}
            >
              <Ionicons
                name={laundryType === t.value ? 'radio-button-on' : 'radio-button-off'}
                size={18}
                color={laundryType === t.value ? COLORS.Primary : COLORS.TextSecondary}
              />
              <Text style={styles.radioText}>{t.label}</Text>
            </TouchableOpacity>
          ))}
        </View>

        {/* ---- WHEN IT HAPPENED ----
            The whole point of a direct entry: this date and time become the
            order's `created_at`, which is what the invoice and every report
            file it under. `entered_at` separately keeps when it was typed.

            BACKWARDS FROM TODAY, not forwards. `dateRange` walks forward for
            scheduling a pickup; this is recording something already done, so
            the calendar offers today and the days before it. */}
        <Text style={styles.label}>Order Date</Text>

        {/* The field-plus-calendar the Add Backdated Walking Order sheet
            uses, so the two backdated-entry flows pick a date the same way. */}
        <TouchableOpacity
          style={[styles.select, { gap: 8, justifyContent: 'flex-start' }]}
          onPress={() => setPicking(true)}
          accessibilityRole="button"
          accessibilityLabel={`Order date: ${formatLongDateIST(orderDate)}`}
          accessibilityHint="Opens a calendar to choose the date this laundry was taken."
        >
          <Ionicons name="calendar-outline" size={18} color={COLORS.Primary} />
          <Text style={styles.selectText}>{formatLongDateIST(orderDate)}</Text>
        </TouchableOpacity>

        {/* The same strip idiom for the time, so the two read as one control.
            Half-hourly through the working day: a counter handover is not
            remembered to the minute, and a fixed list cannot be mistyped. */}
        <Text style={styles.label}>Order Time</Text>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.timeRow}
        >
          {TIME_OPTIONS.map((time) => {
            const isSelected = time === orderTime;
            return (
              <TouchableOpacity
                key={time}
                style={[styles.timeChip, isSelected && styles.timeChipSelected]}
                onPress={() => setOrderTime(time)}
                activeOpacity={0.8}
                accessibilityRole="radio"
                accessibilityState={{ selected: isSelected }}
                accessibilityLabel={`Order time ${formatClockIST(time)}`}
              >
                <Text style={[styles.timeChipText, isSelected && styles.timeChipTextSelected]}>
                  {formatClockIST(time)}
                </Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>
        <Text style={styles.whenCaption}>
          Filing this order as {formatLongDateIST(orderDate)} at {formatClockIST(orderTime)}.
        </Text>

        {/* ---- ITEMS ---- */}
        {loadingItems ? (
          <ActivityIndicator style={{ marginTop: SPACING.lg }} color={COLORS.Primary} />
        ) : !businessId ? (
          <Text style={styles.hint}>Select a business to see its items.</Text>
        ) : items.length === 0 ? (
          <>
            <Text style={styles.hint}>
              This business has no priced items at the {laundryType === 'hotel' ? 'Hotel' : 'Guest'} rate.
              Set prices before entering an order.
            </Text>
            <AddNewItemButton onPress={openPriceList} />
          </>
        ) : (
          <>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: SPACING.sm }}>
              <Text style={[styles.sectionTitle, { flex: 1 }]}>Items ({items.length})</Text>
            </View>
            {/* ---- WHEN THE ITEM WANTED IS NOT ON THE LIST ----
                An item with no price for this business does not appear
                above at all, so there is nothing to tap and nothing saying
                why. This opens that business's own price list, and the
                entry already typed survives the trip. */}
            <AddNewItemButton onPress={openPriceList} />
            {items.map((item) => {
              const single = item.services.length === 1;
              const chosen = chosenService[item.item_id];
              const unit = chosenUnit[item.item_id] || defaultUnitFor(item.unit);
              return (
                <View key={item.item_id} style={styles.row}>
                  {/* ---- ITEM NAME + UNIT ----
                      The unit is no longer a fixed label: a line can be
                      entered by the piece or by weight, so the catalogue
                      unit only decides which chip the card opens on. */}
                  <View style={styles.nameCell}>
                    <Text style={styles.itemName} numberOfLines={3}>{item.item_name}</Text>
                    <View style={styles.unitRow}>
                      <Text style={styles.itemMeta}>Unit</Text>
                      {ENTRY_UNITS.map((u) => {
                        const isSelected = unit === u;
                        return (
                          <TouchableOpacity
                            key={u}
                            style={[styles.unitChip, isSelected && styles.unitChipSelected]}
                            onPress={() => setChosenUnit((prev) => ({ ...prev, [item.item_id]: u }))}
                            activeOpacity={0.7}
                            accessibilityRole="radio"
                            accessibilityState={{ selected: isSelected }}
                            accessibilityLabel={`${u} for ${item.item_name}`}
                          >
                            <Text
                              style={[styles.unitChipText, isSelected && styles.unitChipTextSelected]}
                            >
                              {u}
                            </Text>
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                  </View>

                  {/* ---- QUANTITY ---- */}
                  <View style={styles.qtyCell}>
                    <TextInput
                      style={styles.quantityInput}
                      value={quantities[item.item_id] || ''}
                      onChangeText={(text) => handleQuantity(item.item_id, text)}
                      keyboardType="number-pad"
                      inputMode="numeric"
                      maxLength={5}
                      selectTextOnFocus
                      accessibilityLabel={`Quantity for ${item.item_name}`}
                    />
                  </View>

                  {/* ---- SERVICE ----
                      One service is not a choice, so it is stated as a line;
                      several get stacked radio options. The same rule the
                      business side applies. */}
                  <View style={[styles.serviceCell, styles.serviceCellHighlight]}>
                    {single ? (
                      <View style={styles.serviceOption}>
                        <Ionicons name="radio-button-on" size={16} color={COLORS.Primary} />
                        <Text style={styles.serviceOptionText}>
                          {item.services[0].service_name}
                        </Text>
                      </View>
                    ) : (
                      item.services.map((s) => {
                        const isSelected = chosen === s.service_id;
                        return (
                          <TouchableOpacity
                            key={s.service_id}
                            style={styles.serviceOption}
                            onPress={() =>
                              setChosenService((prev) => ({ ...prev, [item.item_id]: s.service_id }))
                            }
                            activeOpacity={0.7}
                            accessibilityRole="radio"
                            accessibilityState={{ selected: isSelected }}
                          >
                            <Ionicons
                              name={isSelected ? 'radio-button-on' : 'radio-button-off'}
                              size={16}
                              color={isSelected ? COLORS.Primary : COLORS.PrimaryDark}
                            />
                            <Text
                              style={[
                                styles.serviceOptionText,
                                isSelected && styles.serviceOptionTextSelected,
                              ]}
                            >
                              {s.service_name}
                            </Text>
                          </TouchableOpacity>
                        );
                      })
                    )}
                  </View>
                </View>
              );
            })}
          </>
        )}

        {error ? <Text style={styles.error}>{error}</Text> : null}
      </ScrollView>

      {/* ---- SUMMARY + SUBMIT ---- */}
      <View style={styles.footer}>
        <View style={styles.footerTotals}>
          <Text style={styles.footerText}>
            {enteredLines.length} item(s) · {totalPieces} piece(s)
          </Text>
          <Text style={styles.footerAmount}>INR {totalAmount.toFixed(2)}</Text>
        </View>
        <TouchableOpacity
          style={[styles.submit, (submitting || enteredLines.length === 0) && styles.submitDisabled]}
          disabled={submitting || enteredLines.length === 0}
          onPress={handleSubmit}
          activeOpacity={0.85}
        >
          {submitting ? (
            <ActivityIndicator color={COLORS.Surface} />
          ) : (
            <Text style={styles.submitText}>SUBMIT ENTRY</Text>
          )}
        </TouchableOpacity>
      </View>

      {/* The calendar the rest of the app already uses. `maxDate` keeps the
          entry in the past, matching the future-date guard in handleSubmit. */}
      <SorterCalendar
        visible={picking}
        value={orderDate}
        maxDate={todayIST()}
        title="Order date"
        onSelect={(key) => {
          setOrderDate(key);
          setPicking(false);
        }}
        onClose={() => setPicking(false)}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: COLORS.Background },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.sm,
    backgroundColor: COLORS.Primary,
  },
  backBtn: { padding: 4 },
  headerTitle: { color: COLORS.Surface, fontSize: 17, fontWeight: '700' },

  body: { padding: SPACING.md, paddingBottom: SPACING.xl },
  label: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.PrimaryDark,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    marginTop: SPACING.md,
    marginBottom: SPACING.xs,
  },
  select: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 46,
    paddingHorizontal: SPACING.sm,
    borderWidth: 1,
    borderColor: COLORS.Border,
    borderRadius: BORDER_RADIUS.sm,
    backgroundColor: COLORS.Surface,
  },
  selectText: { color: COLORS.TextPrimary, flex: 1 },
  selectPlaceholder: { color: COLORS.TextSecondary, flex: 1 },
  pickerList: {
    marginTop: 4,
    borderWidth: 1,
    borderColor: COLORS.Border,
    borderRadius: BORDER_RADIUS.sm,
    backgroundColor: COLORS.Surface,
    overflow: 'hidden',
  },
  pickerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.xs,
    paddingHorizontal: SPACING.sm,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: COLORS.Border,
  },
  pickerRowText: { flex: 1, color: COLORS.TextPrimary, fontSize: 13 },

  radioRow: { flexDirection: 'row', gap: SPACING.lg },
  radioOption: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 40 },
  radioText: { color: COLORS.TextPrimary, fontSize: 14 },

  timeRow: { gap: SPACING.xs, paddingVertical: 2 },
  timeChip: {
    minHeight: 40,
    justifyContent: 'center',
    paddingHorizontal: SPACING.sm,
    borderRadius: BORDER_RADIUS.sm,
    borderWidth: 1,
    borderColor: COLORS.Border,
    backgroundColor: COLORS.Surface,
  },
  timeChipSelected: { borderColor: COLORS.Primary, backgroundColor: COLORS.Primary },
  timeChipText: { fontSize: 13, color: COLORS.TextPrimary },
  timeChipTextSelected: { color: COLORS.Surface, fontWeight: '700' },
  whenCaption: {
    marginTop: SPACING.xs,
    fontSize: 12,
    color: COLORS.TextSecondary,
  },

  sectionTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: COLORS.PrimaryDark,
    marginTop: SPACING.lg,
    marginBottom: SPACING.xs,
  },
  hint: { color: COLORS.TextSecondary, fontSize: 13, marginTop: SPACING.lg, lineHeight: 19 },

  /* The business-side item row, reproduced: name, one roomy quantity box,
     and the item's services on a tinted column. */
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingVertical: SPACING.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: COLORS.Border,
  },
  nameCell: { flex: 1, paddingRight: SPACING.xs },
  itemName: { fontSize: 14, fontWeight: '600', color: COLORS.TextPrimary },
  itemMeta: { fontSize: 11, color: COLORS.TextSecondary, marginTop: 2 },
  unitRow: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 4 },
  unitChip: {
    minWidth: 34,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderWidth: 1,
    borderColor: COLORS.Border,
    borderRadius: BORDER_RADIUS.sm,
    backgroundColor: COLORS.Surface,
    alignItems: 'center',
  },
  unitChipSelected: { borderColor: COLORS.Primary, backgroundColor: COLORS.Background },
  unitChipText: { fontSize: 11, color: COLORS.TextSecondary },
  unitChipTextSelected: { color: COLORS.PrimaryDark, fontWeight: '700' },
  qtyCell: { width: 62, alignItems: 'center' },
  quantityInput: {
    width: 58,
    minHeight: 42,
    textAlign: 'center',
    borderWidth: 1,
    borderColor: COLORS.Border,
    borderRadius: BORDER_RADIUS.sm,
    backgroundColor: COLORS.Surface,
    color: COLORS.TextPrimary,
    fontSize: 15,
    fontWeight: '600',
  },
  serviceCell: { width: 132, paddingLeft: SPACING.xs },
  serviceCellHighlight: {
    backgroundColor: COLORS.Background,
    borderRadius: BORDER_RADIUS.sm,
    paddingVertical: 4,
  },
  serviceOption: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingVertical: 3 },
  serviceOptionText: { fontSize: 12, color: COLORS.TextPrimary, flexShrink: 1 },
  serviceOptionTextSelected: { fontWeight: '700', color: COLORS.PrimaryDark },

  error: {
    marginTop: SPACING.md,
    color: COLORS.Error,
    fontSize: 13,
    lineHeight: 19,
  },

  footer: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: COLORS.Border,
    padding: SPACING.md,
    backgroundColor: COLORS.Surface,
  },
  footerTotals: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: SPACING.sm,
  },
  footerText: { color: COLORS.TextSecondary, fontSize: 13 },
  footerAmount: { color: COLORS.PrimaryDark, fontSize: 15, fontWeight: '700' },
  submit: {
    minHeight: 48,
    borderRadius: BORDER_RADIUS.sm,
    backgroundColor: COLORS.Primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  submitDisabled: { opacity: 0.5 },
  submitText: { color: COLORS.Surface, fontWeight: '800', letterSpacing: 0.5 },
});
