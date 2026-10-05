import React, { useMemo, useState } from 'react';
import {
  View, Text, TextInput, TouchableOpacity, Modal, ActivityIndicator, StyleSheet,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { WebView } from 'react-native-webview';
import { Ionicons } from '@expo/vector-icons';
import * as Location from 'expo-location';
import { COLORS, SPACING, TYPOGRAPHY, BORDER_RADIUS } from '../../constants/theme';
import {
  buildLocationPickerHtml, DEFAULT_MAP_CENTRE, PickerCoords,
} from './locationPickerHtml';
import { coordinateError, readCoordinates, formatCoordinate } from '../../utils/coordinates';

/**
 * LATITUDE, LONGITUDE, AND THE MAP THAT FILLS THEM IN.
 *
 * ONE CONTROL FOR EVERY ADDRESS IN THE APP — business registration, the
 * Manager's New Business form, and a customer adding or editing an address.
 * They all need the same thing and must all refuse the same values; three
 * hand-rolled pairs of number fields is three chances for one of them to
 * accept a longitude of 181.
 *
 * ============================================================
 * THE FIELDS STAY VISIBLE, AND STAY EDITABLE
 * ============================================================
 *
 * The map fills them in; it does not replace them. Somebody who already has
 * the coordinates from a survey or a previous record can type them, somebody
 * who dragged the pin can see exactly what was captured before saving, and a
 * one-digit correction does not mean reopening the map. It is also what
 * keeps the control usable when the tiles fail to load — which is the whole
 * reason the map's own error says to close it and type instead.
 *
 * ============================================================
 * WHY THE MAP IS LEAFLET AND NOT GOOGLE
 * ============================================================
 *
 * Both Store Locators already draw Leaflet and OpenStreetMap in a WebView.
 * It needs no provider key, so there is no key to embed in the app, restrict
 * in a console, or discover has stopped working because billing lapsed, and
 * no native module to add to a project whose `android/` folder is checked in
 * and therefore never regenerated from the config. The tiles look different
 * from Google's; dropping a pin works the same.
 *
 * ============================================================
 * WHAT IS VALID
 * ============================================================
 *
 * Latitude -90..90, longitude -180..180, judged by `utils/coordinates` —
 * the same bounds and the same sentences the server uses. The caller asks
 * `coordinateError` whether it may submit; this component never decides that
 * on its own, because the screen owns its submit rules.
 */

export interface LocationValue {
  /** As typed. Kept as strings so a half-typed "-" or "18." is not destroyed. */
  latitude: string;
  longitude: string;
}

interface Props {
  value: LocationValue;
  onChange: (next: LocationValue) => void;
  /** Names the place in every message: 'business', 'delivery', 'establishment'. */
  subject: string;
  /** Shown above the control. */
  label?: string;
  /** The screen's own error for this field, shown under it. */
  error?: string;
  /** Hides the heading when the screen already has one. */
  hideLabel?: boolean;
}

export default function LocationPickerField({
  value, onChange, subject, label = 'Location', error, hideLabel,
}: Props) {
  const [open, setOpen] = useState(false);
  const [locating, setLocating] = useState(false);
  const [mapFailed, setMapFailed] = useState(false);
  const [note, setNote] = useState('');
  /** The WebView, so the locate button can move the pin inside it. */
  const webRef = React.useRef<WebView>(null);

  const picked = readCoordinates(value.latitude, value.longitude);
  const liveError = error ?? null;

  /*
   * The map's starting point and its HTML are built ONCE PER OPENING, not on
   * every keystroke: rebuilding the source while the sheet is open reloads
   * the WebView and throws away the pin the person just placed.
   */
  const html = useMemo(
    () => {
      const start: PickerCoords = picked ?? DEFAULT_MAP_CENTRE;
      return buildLocationPickerHtml(start, picked !== null);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [open]
  );

  const set = (coords: PickerCoords) => {
    onChange({
      latitude: formatCoordinate(coords.latitude),
      longitude: formatCoordinate(coords.longitude),
    });
  };

  /**
   * The device's own position, handed to the map rather than read inside it.
   *
   * The WebView asking for geolocation would be a second permission prompt
   * for something the app has already been granted, and on Android a WebView
   * prompt is easy to miss entirely.
   */
  const useMyLocation = async () => {
    if (locating) return;
    setLocating(true);
    setNote('');
    try {
      const permission = await Location.requestForegroundPermissionsAsync();
      if (permission.status !== 'granted') {
        setNote('Location permission was declined. Tap the map to place the pin instead.');
        return;
      }
      const fix = await Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.Balanced,
      });
      const coords = {
        latitude: fix.coords.latitude,
        longitude: fix.coords.longitude,
      };
      set(coords);
      // Move the pin too, so the map agrees with the fields.
      webRef.current?.injectJavaScript(
        `window.swachhamGoTo && window.swachhamGoTo(${coords.latitude}, ${coords.longitude}); true;`
      );
    } catch {
      setNote('Could not read your location. Tap the map to place the pin instead.');
    } finally {
      setLocating(false);
    }
  };

  const onMessage = (raw: string) => {
    try {
      const message = JSON.parse(raw);
      if (message?.type === 'PICK') {
        set({ latitude: Number(message.latitude), longitude: Number(message.longitude) });
      } else if (message?.type === 'MAP_ERROR') {
        setMapFailed(true);
      }
    } catch {
      // A message this component does not understand is not worth failing on.
    }
  };

  return (
    <View>
      {!hideLabel ? (
        <Text style={styles.label}>
          {label} <Text style={styles.required}>*</Text>
        </Text>
      ) : null}

      <TouchableOpacity
        style={styles.mapButton}
        onPress={() => { setMapFailed(false); setNote(''); setOpen(true); }}
        activeOpacity={0.85}
        accessibilityRole="button"
        accessibilityLabel={`Select ${subject} location on the map`}
      >
        <Ionicons name="map-outline" size={18} color={COLORS.Surface} />
        <Text style={styles.mapButtonText}>
          {picked ? 'Change Location on Map' : 'Select Location on Map'}
        </Text>
      </TouchableOpacity>

      {/* THE TWO FIELDS, always shown. See the note at the top of the file. */}
      <View style={styles.pair}>
        <View style={styles.half}>
          <Text style={styles.subLabel}>Latitude</Text>
          <TextInput
            style={[styles.input, liveError && styles.inputError]}
            value={value.latitude}
            onChangeText={(text) => onChange({ ...value, latitude: text })}
            placeholder="18.520430"
            placeholderTextColor={COLORS.TextSecondary}
            /* `numbers-and-punctuation` rather than `numeric`: a minus sign
               and a decimal point are both needed and the plain numeric pad
               offers neither on iOS. */
            keyboardType="numbers-and-punctuation"
            accessibilityLabel="Latitude"
          />
        </View>
        <View style={styles.half}>
          <Text style={styles.subLabel}>Longitude</Text>
          <TextInput
            style={[styles.input, liveError && styles.inputError]}
            value={value.longitude}
            onChangeText={(text) => onChange({ ...value, longitude: text })}
            placeholder="73.856744"
            placeholderTextColor={COLORS.TextSecondary}
            keyboardType="numbers-and-punctuation"
            accessibilityLabel="Longitude"
          />
        </View>
      </View>

      {liveError ? (
        <Text style={styles.error}>{liveError}</Text>
      ) : picked ? (
        <Text style={styles.ok}>
          <Ionicons name="checkmark-circle" size={12} color={COLORS.Success} /> Location set.
        </Text>
      ) : (
        <Text style={styles.hint}>
          Pick the exact spot a rider should come to.
        </Text>
      )}

      {/* ---- THE MAP ---- */}
      <Modal
        visible={open}
        animationType="slide"
        onRequestClose={() => setOpen(false)}
      >
        <SafeAreaView style={styles.sheet} edges={['top', 'bottom']}>
          <View style={styles.sheetHeader}>
            <TouchableOpacity
              style={styles.iconBtn}
              onPress={() => setOpen(false)}
              accessibilityLabel="Close the map"
            >
              <Ionicons name="close" size={22} color={COLORS.TextPrimary} />
            </TouchableOpacity>
            <Text style={styles.sheetTitle} numberOfLines={1}>Select location</Text>
            <TouchableOpacity
              style={styles.iconBtn}
              onPress={useMyLocation}
              disabled={locating}
              accessibilityLabel="Move the pin to my current location"
            >
              {locating
                ? <ActivityIndicator size="small" color={COLORS.Primary} />
                : <Ionicons name="locate" size={21} color={COLORS.Primary} />}
            </TouchableOpacity>
          </View>

          <View style={styles.mapWrap}>
            <WebView
              ref={webRef}
              originWhitelist={['*']}
              source={{ html }}
              javaScriptEnabled
              domStorageEnabled
              onMessage={(event) => onMessage(event.nativeEvent.data)}
              onError={() => setMapFailed(true)}
              onHttpError={() => setMapFailed(true)}
              startInLoadingState
              renderLoading={() => (
                <View style={styles.mapLoading}>
                  <ActivityIndicator color={COLORS.Primary} />
                </View>
              )}
            />
          </View>

          {mapFailed ? (
            <Text style={styles.sheetWarn}>
              The map could not be loaded. Close this and type the latitude and
              longitude instead.
            </Text>
          ) : null}
          {note ? <Text style={styles.sheetWarn}>{note}</Text> : null}

          <View style={styles.sheetFooter}>
            <Text style={styles.sheetCoords}>
              {picked
                ? `${formatCoordinate(picked.latitude)}, ${formatCoordinate(picked.longitude)}`
                : 'No point selected yet'}
            </Text>
            {/*
              Confirm closes the sheet; it does not "apply" anything. Every
              pick is already in the fields, so a person who taps the system
              back button keeps what they chose rather than losing it.
            */}
            <TouchableOpacity
              style={[styles.confirm, !picked && styles.confirmDisabled]}
              onPress={() => setOpen(false)}
              disabled={!picked}
              accessibilityRole="button"
              accessibilityLabel="Use this location"
            >
              <Text style={styles.confirmText}>Use This Location</Text>
            </TouchableOpacity>
          </View>
        </SafeAreaView>
      </Modal>
    </View>
  );
}

/** Re-exported so a screen validates with the same words this field shows. */
export { coordinateError };

const styles = StyleSheet.create({
  label: {
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: TYPOGRAPHY.sizes.sm,
    fontWeight: '600',
    color: COLORS.TextPrimary,
    marginBottom: 6,
  },
  required: { color: COLORS.Error },
  subLabel: {
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: TYPOGRAPHY.sizes.xs,
    color: COLORS.TextSecondary,
    marginBottom: 4,
  },
  mapButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    minHeight: 46,
    borderRadius: BORDER_RADIUS.sm,
    backgroundColor: COLORS.Primary,
  },
  mapButtonText: {
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: TYPOGRAPHY.sizes.sm,
    fontWeight: '700',
    color: COLORS.Surface,
  },
  pair: { flexDirection: 'row', gap: SPACING.sm, marginTop: SPACING.sm },
  half: { flex: 1 },
  input: {
    minHeight: 46,
    paddingHorizontal: SPACING.sm,
    borderWidth: 1,
    borderColor: COLORS.Border,
    borderRadius: BORDER_RADIUS.sm,
    backgroundColor: COLORS.Surface,
    color: COLORS.TextPrimary,
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: TYPOGRAPHY.sizes.sm,
  },
  inputError: { borderColor: COLORS.Error },
  error: {
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: TYPOGRAPHY.sizes.xs,
    color: COLORS.Error,
    marginTop: 5,
  },
  ok: {
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: TYPOGRAPHY.sizes.xs,
    color: COLORS.Success,
    marginTop: 5,
  },
  hint: {
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: TYPOGRAPHY.sizes.xs,
    color: COLORS.TextSecondary,
    marginTop: 5,
  },

  sheet: { flex: 1, backgroundColor: COLORS.Background },
  sheetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
    paddingHorizontal: SPACING.sm,
    paddingVertical: SPACING.xs,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.Border,
    backgroundColor: COLORS.Surface,
  },
  iconBtn: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  sheetTitle: {
    flex: 1,
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: TYPOGRAPHY.sizes.base,
    fontWeight: '700',
    color: COLORS.TextPrimary,
  },
  mapWrap: { flex: 1 },
  /* Written out rather than `StyleSheet.absoluteFillObject`, which this RN
     version's types do not declare — the same reason StoreLocatorScreen
     still fails to typecheck on that property. */
  mapLoading: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sheetWarn: {
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: TYPOGRAPHY.sizes.xs,
    color: COLORS.Error,
    paddingHorizontal: SPACING.md,
    paddingTop: SPACING.xs,
  },
  sheetFooter: {
    gap: SPACING.xs,
    padding: SPACING.md,
    borderTopWidth: 1,
    borderTopColor: COLORS.Border,
    backgroundColor: COLORS.Surface,
  },
  sheetCoords: {
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: TYPOGRAPHY.sizes.sm,
    fontWeight: '700',
    color: COLORS.TextPrimary,
    textAlign: 'center',
  },
  confirm: {
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: BORDER_RADIUS.sm,
    backgroundColor: COLORS.Primary,
  },
  confirmDisabled: { opacity: 0.5 },
  confirmText: {
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: TYPOGRAPHY.sizes.base,
    fontWeight: '700',
    color: COLORS.Surface,
  },
});
