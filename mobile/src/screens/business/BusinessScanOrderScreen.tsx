import React, { useEffect, useRef, useState } from 'react';
import {
  View, Text, ScrollView, TouchableOpacity, TextInput, ActivityIndicator,
  Image, Alert, StyleSheet,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import { COLORS, SPACING, TYPOGRAPHY, BORDER_RADIUS } from '../../constants/theme';
import BusinessHeader from '../../components/business/BusinessHeader';
import chatApi, {
  ChatOrderDraft, ScannedLine, ScanLineConfidence,
} from '../../services/chatApi';
import businessOrderApi, {
  BusinessItem, LaundryServiceType,
} from '../../services/businessOrderApi';
import { extractErrorMessage } from '../../services/api';

/**
 * SCAN ORDER — photograph the written list, check it, place it.
 *
 * ============================================================
 * IT PLACES THE ORDER THROUGH THE EXISTING FLOW, AND ONLY THAT
 * ============================================================
 *
 * The scan produces the same `ChatOrderDraft` the assistant produces, and
 * CONFIRM calls the same `chatApi.confirmOrder` the assistant calls — which
 * re-resolves every line against the business's own catalogue, fills the
 * real cart and calls the real order endpoint. There is no second order
 * path here and nothing in this file writes an order.
 *
 * ============================================================
 * FOUR STEPS, IN THE ORDER THE DECISIONS ARE MADE
 * ============================================================
 *
 *   1  Hotel or Guest      decides which catalogue the items resolve against
 *   2  Regular or Express  the order type, as the operation words it
 *   3  the photograph      camera or gallery
 *   4  review              correct anything, then confirm
 *
 * The first two come BEFORE the photo because the reader needs them: the
 * same word on a page resolves to a different catalogue row depending on
 * which laundry type was chosen, so asking afterwards would mean reading
 * the page twice.
 *
 * ============================================================
 * NOTHING IS ORDERED FROM WHAT THE CAMERA SAW
 * ============================================================
 *
 * Step 4 is the point of the feature, not a courtesy. The reader misreads
 * handwriting — digits most of all — so every line arrives with how sure
 * the server is about it, and CONFIRM is refused while any line is still
 * flagged. A line nothing in the catalogue fits is shown too, flagged,
 * rather than dropped: a missing line is invisible, and a garment silently
 * left out is worse than one that needs a tap.
 */

type Step = 'laundry' | 'order_type' | 'capture' | 'review';

/**
 * How many sheets one scanned order may carry.
 *
 * Matches MAX_PAGES on the server, which is what actually refuses a
 * seventh; this is so the buttons stop offering one first.
 */
const MAX_PHOTOS = 6;

const LAUNDRY: Array<{ key: 'hotel' | 'guest'; label: string; hint: string; icon: any }> = [
  { key: 'hotel', label: 'Hotel Laundry', hint: 'The establishment\'s own linen', icon: 'business-outline' },
  { key: 'guest', label: 'Guest Laundry', hint: 'A guest\'s or staff member\'s clothes', icon: 'person-outline' },
];

/*
 * REGULAR AND EXPRESS ON SCREEN; standard and quick in the tables. The
 * stored spellings are not renamed for a label — every reader of that
 * column would have to change — so the mapping lives here and in
 * `resolveOrderType` on the server, which accepts both.
 */
const ORDER_TYPES: Array<{ key: 'standard' | 'quick'; label: string; hint: string; icon: any }> = [
  { key: 'standard', label: 'Regular', hint: 'The usual turnaround', icon: 'time-outline' },
  { key: 'quick', label: 'Express', hint: 'Priority handling', icon: 'flash-outline' },
];

/**
 * What a service is called when the catalogue has not said.
 *
 * The names come from the catalogue so the two can never drift; this only
 * covers the moment before that request lands, and the odd code the
 * catalogue has no row for.
 */
const FALLBACK_SERVICE_LABEL: Record<string, string> = {
  wash_fold: 'Wash & Fold',
  wash_iron: 'Wash & Iron',
  dry_clean: 'Dry Clean',
};

/** How long to wait after a keystroke before searching the catalogue. */
const SEARCH_DEBOUNCE_MS = 350;

const CONFIDENCE_META: Record<ScanLineConfidence, { label: string; colour: string }> = {
  matched: { label: 'Read', colour: COLORS.Success },
  quantity_unclear: { label: 'Check quantity', colour: COLORS.Warning },
  service_unclear: { label: 'Choose service', colour: COLORS.Warning },
  ambiguous: { label: 'Confirm item', colour: COLORS.Warning },
  unmatched: { label: 'Not recognised', colour: COLORS.Error },
};

export default function BusinessScanOrderScreen({ navigation }: any) {
  /*
   * THE SCROLLER, so a failure can be brought into view.
   *
   * The error banner sits at the top of the page. By the time a photo is
   * taken the user is scrolled down to step 3, so a banner appearing above
   * them was invisible — which made a REPORTED failure indistinguishable
   * from nothing happening at all. `fail` below sets the message and
   * scrolls to it, and every failure path goes through it.
   */
  const scroller = useRef<ScrollView>(null);
  const [step, setStep] = useState<Step>('laundry');
  const [laundryType, setLaundryType] = useState<'hotel' | 'guest' | null>(null);
  const [orderType, setOrderType] = useState<'standard' | 'quick' | null>(null);

  /**
   * THE PHOTOGRAPHS, IN THE ORDER THEY WERE TAKEN.
   *
   * A written laundry list runs onto a second and third sheet, and a scan
   * that could only take one of them made the feature useless for exactly
   * the orders big enough to be worth scanning. They are read together and
   * the same item appearing on two sheets is added up, not listed twice.
   */
  const [photos, setPhotos] = useState<Array<{ uri: string; base64: string; mimeType: string }>>([]);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState('');

  /** Says what went wrong AND makes sure it is on screen. */
  const fail = (message: string) => {
    setError(message);
    // After the render that shows the banner, not before it exists.
    requestAnimationFrame(() => scroller.current?.scrollTo({ y: 0, animated: true }));
  };

  const [lines, setLines] = useState<ScannedLine[]>([]);
  const [recognised, setRecognised] = useState('');
  const [placing, setPlacing] = useState(false);

  /*
   * EDITING A LINE, AND ADDING ONE.
   *
   * `editorFor` is the index being edited, 'new' while adding, or null when
   * the editor is closed — one editor, because editing a misread line and
   * adding a missing one are the same form with different starting values.
   *
   * THE NAME IS A CATALOGUE CHOICE, NOT FREE TEXT. Confirming an order
   * re-resolves every line by `item_id` against this business's own priced
   * catalogue, so a typed name that matches nothing would be accepted here
   * and refused at the end, after the reviewer thought they had fixed it.
   * The field searches, and a line is only saved once a real item is
   * chosen.
   */
  const [editorFor, setEditorFor] = useState<number | 'new' | null>(null);
  const [editQuery, setEditQuery] = useState('');
  const [editQuantity, setEditQuantity] = useState('1');
  const [editPicked, setEditPicked] = useState<BusinessItem | null>(null);
  const [editResults, setEditResults] = useState<BusinessItem[]>([]);
  const [editSearching, setEditSearching] = useState(false);

  /** Service names, from the catalogue, so a new line is labelled like any other. */
  const [services, setServices] = useState<LaundryServiceType[]>([]);
  useEffect(() => {
    businessOrderApi
      .getLaundryServices()
      .then((response) => setServices(response.data.serviceTypes || []))
      .catch(() => { /* the fallback labels cover this */ });
  }, []);

  const serviceLabel = (code: string) =>
    services.find((service) => service.code === code)?.name
      || FALLBACK_SERVICE_LABEL[code]
      || code;

  /* A guest order still needs its room or staff detail; the page cannot
     know it, so it is asked for here rather than guessed. */
  const [guestFor, setGuestFor] = useState<'ROOM' | 'STAFF' | null>(null);
  const [guestRoom, setGuestRoom] = useState('');
  const [guestStaff, setGuestStaff] = useState('');

  /* ---- THE PHOTOGRAPH ---- */

  const pick = async (from: 'camera' | 'library') => {
    setError('');
    try {
      /*
       * THE CAMERA IS GATED ON ITS PERMISSION. THE GALLERY IS NOT.
       *
       * Opening the gallery goes through Android's own photo picker, which
       * returns one chosen image and needs no permission at all — the OS
       * never hands the app access to the library. Demanding one first
       * would be asking for more than the task needs, and on a device where
       * the request is refused it would block a path that would have worked.
       *
       * So the library is simply launched. If the device really cannot open
       * it, the launch throws and the catch below says so — which is a
       * truer message than guessing at a permission beforehand.
       */
      if (from === 'camera') {
        const permission = await ImagePicker.requestCameraPermissionsAsync();
        if (permission.status !== 'granted') {
          fail(
            permission.canAskAgain
              ? 'Camera permission is needed to photograph the order.'
              : 'Camera permission is blocked. Allow it in Settings, or upload a scan instead.'
          );
          return;
        }
      }

      const options: ImagePicker.ImagePickerOptions = {
        mediaTypes: ['images'],
        /*
         * BASE64 STRAIGHT OUT, so the file never has to be read back off
         * disk — the same path the Sorter's defect capture takes.
         *
         * Quality 0.8 rather than 1: a laundry list is text on paper and
         * the last fifth of the file size buys no legibility, while a
         * 5 MB upload on a hotel's connection costs real seconds.
         */
        base64: true,
        quality: 0.8,
        allowsEditing: false,
      };

      const result = from === 'camera'
        ? await ImagePicker.launchCameraAsync(options)
        : await ImagePicker.launchImageLibraryAsync(options);

      // Backing out of the picker is an answer, not a fault. It is the ONLY
      // case that may pass in silence.
      if (result.canceled) return;

      const asset = result.assets?.[0];
      /*
       * EVERY OTHER EMPTY-HANDED OUTCOME SAYS SO.
       *
       * This used to `return` whenever the asset carried no base64, beside
       * the cancel test and just as quietly — so a picker that handed back
       * an image the app could not read looked exactly like a tap that did
       * nothing. "I took a photo and nothing happened" is what that bug
       * looks like from the outside, and nothing on screen or in the logs
       * said otherwise.
       */
      if (!asset) {
        fail('No image came back from the picker. Please try again.');
        return;
      }
      if (!asset.base64) {
        fail(
          'That image could not be read from the device. '
            + 'Try taking the photo again, or pick a different file.'
        );
        return;
      }

      /*
       * ADDED TO THE LIST, NOT READ IMMEDIATELY. Reading used to start the
       * moment a photo was taken, which left no way to add a second sheet.
       * The list is read when READ THE ORDER is pressed.
       */
      setPhotos((current) => [
        ...current,
        { uri: asset.uri, base64: asset.base64!, mimeType: asset.mimeType || 'image/jpeg' },
      ]);
    } catch (e: any) {
      fail(extractErrorMessage(e, 'That image could not be opened.'));
    }
  };

  const read = async () => {
    /*
     * Both choices are made before the camera opens, so this cannot
     * normally be false — but it returned in silence if it ever were, which
     * is the same invisible dead end as above.
     */
    if (!laundryType || !orderType) {
      fail('Choose the laundry type and the order type first.');
      return;
    }
    if (photos.length === 0) {
      fail('Take or upload a photo of the order first.');
      return;
    }
    setReading(true);
    setError('');
    try {
      const result = await chatApi.scanOrder({
        laundryType,
        orderType,
        images: photos.map((photo) => ({
          imageBase64: photo.base64,
          mimeType: photo.mimeType,
        })),
      });
      /*
       * A read that matched nothing is reported here rather than leaving
       * the screen on step 3 with no explanation. The server refuses an
       * empty page with a 422, so this covers the case where it answers
       * successfully with nothing in it.
       */
      if (!result.lines || result.lines.length === 0) {
        setRecognised(result.recognised_text || '');
        fail(
          'Nothing on that page matched your catalogue. '
            + 'Check the photo shows the item list, or enter the order by hand.'
        );
        return;
      }
      setLines(result.lines);
      setRecognised(result.recognised_text);
      setStep('review');
    } catch (e: any) {
      fail(extractErrorMessage(e, 'That order could not be read.'));
    } finally {
      setReading(false);
    }
  };

  /*
   * THE CATALOGUE SEARCH, debounced.
   *
   * Scoped to the laundry type this order was scanned under, or the picker
   * would offer Guest items on a Hotel order — and the server would then
   * refuse them at confirmation, which is the slowest possible place to
   * find out.
   */
  useEffect(() => {
    if (editorFor === null) return undefined;
    const term = editQuery.trim();
    if (term.length < 2) {
      setEditResults([]);
      return undefined;
    }
    let cancelled = false;
    setEditSearching(true);
    const timer = setTimeout(() => {
      businessOrderApi
        .searchItems({ search: term, laundryType: laundryType ?? undefined })
        .then((response) => {
          // A result from a term the user has already typed past is not an
          // answer to the question on screen any more.
          if (!cancelled) setEditResults(response.data ?? []);
        })
        .catch(() => { if (!cancelled) setEditResults([]); })
        .finally(() => { if (!cancelled) setEditSearching(false); });
    }, SEARCH_DEBOUNCE_MS);

    return () => { cancelled = true; clearTimeout(timer); };
  }, [editQuery, editorFor, laundryType]);

  /** Opens the editor on an existing line, pre-filled with what it holds. */
  const openEditor = (index: number) => {
    const line = lines[index];
    setEditorFor(index);
    setEditQuery(line.item_name || '');
    setEditQuantity(String(line.quantity));
    setEditPicked(null);
    setEditResults([]);
  };

  /** Opens it empty, to add a line the page did not carry. */
  const openAdd = () => {
    setEditorFor('new');
    setEditQuery('');
    setEditQuantity('1');
    setEditPicked(null);
    setEditResults([]);
  };

  const closeEditor = () => {
    setEditorFor(null);
    setEditQuery('');
    setEditPicked(null);
    setEditResults([]);
  };

  /**
   * Saves the editor onto the draft.
   *
   * A chosen catalogue item settles the id, the name and which services the
   * item may be given. The service is kept when the new item still offers
   * it, taken automatically when there is only one it can be, and otherwise
   * left for the reviewer — which flags the line rather than guessing.
   */
  const saveEditor = () => {
    if (editorFor === null) return;

    const quantity = Number(String(editQuantity).replace(/[^0-9]/g, ''));
    if (!Number.isFinite(quantity) || quantity < 1) {
      fail('Enter a quantity of at least 1.');
      return;
    }

    const existing = typeof editorFor === 'number' ? lines[editorFor] : null;
    const item = editPicked;

    // Editing only the quantity of a line that is already resolved is a
    // legitimate save; adding one without choosing an item is not.
    if (!item && !existing) {
      fail('Choose an item from your catalogue.');
      return;
    }
    if (!item && existing && !existing.item_id) {
      fail('Choose an item from your catalogue for this line.');
      return;
    }

    const options = item
      ? item.service_types.map((code) => ({ code, name: serviceLabel(code) }))
      : existing!.service_options;

    const keptService =
      existing?.service_code && options.some((o) => o.code === existing.service_code)
        ? existing.service_code
        : options.length === 1 ? options[0].code : null;

    const next: ScannedLine = {
      item_id: item ? String(item.id) : existing!.item_id,
      item_name: item ? item.name : existing!.item_name,
      quantity,
      service_code: keptService,
      service_name: keptService ? serviceLabel(keptService) : null,
      service_options: options,
      source_text: existing ? existing.source_text : 'Added by hand',
      page: existing ? existing.page : 0,
      confidence: keptService ? 'matched' : 'service_unclear',
      note: keptService ? null : 'Choose a service for this item.',
      alternatives: [],
    };

    setLines((current) =>
      editorFor === 'new'
        ? [...current, next]
        : current.map((line, i) => (i === editorFor ? next : line))
    );
    closeEditor();
  };

  /* ---- CORRECTING A LINE ---- */

  const update = (index: number, patch: Partial<ScannedLine>) => {
    setLines((current) =>
      current.map((line, i) => (i === index ? { ...line, ...patch } : line))
    );
  };

  /** Choosing an alternative settles the item AND clears the flag. */
  const chooseAlternative = (index: number, itemId: string, itemName: string) => {
    update(index, {
      item_id: itemId,
      item_name: itemName,
      confidence: lines[index].service_code ? 'matched' : 'service_unclear',
      note: lines[index].service_code ? null : 'Choose a service for this item.',
      alternatives: [],
    });
  };

  const chooseService = (index: number, code: string, name: string) => {
    const line = lines[index];
    update(index, {
      service_code: code,
      service_name: name,
      // Settling the service clears the flag only if that was the problem.
      confidence: line.confidence === 'service_unclear' ? 'matched' : line.confidence,
      note: line.confidence === 'service_unclear' ? null : line.note,
    });
  };

  const confirmLine = (index: number) => {
    const line = lines[index];
    update(index, {
      confidence: line.service_code ? 'matched' : 'service_unclear',
      note: line.service_code ? null : 'Choose a service for this item.',
    });
  };

  const removeLine = (index: number) => {
    setLines((current) => current.filter((_, i) => i !== index));
  };

  const unresolved = lines.filter(
    (line) => line.confidence !== 'matched' || !line.item_id || !line.service_code
  ).length;

  /* ---- PLACING IT, THROUGH THE EXISTING FLOW ---- */

  const place = async () => {
    if (placing) return;
    if (lines.length === 0) { fail('There is nothing to order.'); return; }
    if (unresolved > 0) {
      fail(`${unresolved} line${unresolved === 1 ? '' : 's'} still need your attention.`);
      return;
    }
    if (laundryType === 'guest' && !guestFor) {
      fail('Say whether this guest order is for a room or for staff.');
      return;
    }
    if (laundryType === 'guest' && guestFor === 'ROOM' && !guestRoom.trim()) {
      fail('Enter the room number.');
      return;
    }

    const draft: ChatOrderDraft = {
      laundry_type: laundryType,
      order_type: orderType,
      guest_for: laundryType === 'guest' ? guestFor : null,
      guest_room_number: laundryType === 'guest' && guestFor === 'ROOM' ? guestRoom.trim() : null,
      guest_staff_details: laundryType === 'guest' && guestFor === 'STAFF' ? guestStaff.trim() : null,
      lines: lines.map((line) => ({
        item_id: line.item_id,
        item_name: line.item_name,
        quantity: line.quantity,
        service_code: line.service_code,
        service_name: line.service_name,
        service_options: line.service_options,
      })),
    };

    setPlacing(true);
    setError('');
    try {
      // THE EXISTING CONFIRM. Nothing about placing an order is new here.
      const order = await chatApi.confirmOrder(draft);
      Alert.alert(
        'Order placed',
        `${order.order_number} has been placed and is waiting to be accepted.`,
        [{
          text: 'OK',
          /*
           * HOME, NOT THIS PAGE. The order is placed, so the reviewed list
           * and the photographs behind it describe an order that already
           * exists — staying here invites a second placing of the same one.
           *
           * THE SAME NESTED FORM BusinessTimeSlotScreen USES. Home is
           * `HomeScreen` inside BusinessHomeStack, and naming the tab and
           * the screen within it lands on Home rather than wherever that
           * tab was last left. It also clears the scan out of the stack, so
           * Back does not return to a filled-in review of a placed order.
           */
          onPress: () => navigation.navigate('BusinessHome', { screen: 'HomeScreen' }),
        }]
      );
    } catch (e: any) {
      fail(extractErrorMessage(e, 'That order could not be placed.'));
    } finally {
      setPlacing(false);
    }
  };

  /* ---- RENDER ---- */

  /**
   * THE EDITOR, for one line or for a new one.
   *
   * Rendered in place rather than in a modal: the reviewer is comparing the
   * list against a photograph, and a sheet covering that list to ask which
   * item this is takes away the thing they are reading it from.
   */
  const renderEditor = () => (
    <View style={styles.editor}>
      <Text style={styles.editorTitle}>
        {editorFor === 'new' ? 'Add an item' : 'Edit this item'}
      </Text>

      <Text style={styles.editorLabel}>Item name</Text>
      <TextInput
        style={styles.editorInput}
        value={editQuery}
        onChangeText={(text) => { setEditQuery(text); setEditPicked(null); }}
        placeholder="Start typing, then choose from your catalogue"
        placeholderTextColor={COLORS.TextSecondary}
        autoFocus
        accessibilityLabel="Item name"
      />

      {/* WHAT WAS CHOSEN, stated plainly. A search box that merely stops
          showing results leaves it ambiguous whether anything was picked. */}
      {editPicked ? (
        <View style={styles.editorPicked}>
          <Ionicons name="checkmark-circle" size={16} color={COLORS.Success} />
          <Text style={styles.editorPickedText} numberOfLines={1}>
            {editPicked.name}
          </Text>
        </View>
      ) : editSearching ? (
        <Text style={styles.editorHint}>Searching your catalogue…</Text>
      ) : editQuery.trim().length < 2 ? (
        <Text style={styles.editorHint}>Type at least two letters to search.</Text>
      ) : editResults.length === 0 ? (
        <Text style={styles.editorHint}>
          Nothing in your catalogue matches that. Try another word.
        </Text>
      ) : (
        <View style={styles.editorResults}>
          {editResults.slice(0, 6).map((item) => (
            <TouchableOpacity
              key={item.id}
              style={styles.editorResult}
              onPress={() => { setEditPicked(item); setEditQuery(item.name); }}
              accessibilityLabel={`Choose ${item.name}`}
            >
              <Text style={styles.editorResultName} numberOfLines={1}>{item.name}</Text>
              <Text style={styles.editorResultMeta} numberOfLines={1}>
                {item.service_types.map(serviceLabel).join(' · ')}
              </Text>
            </TouchableOpacity>
          ))}
        </View>
      )}

      <Text style={[styles.editorLabel, { marginTop: SPACING.sm }]}>Quantity</Text>
      <TextInput
        style={styles.editorInput}
        value={editQuantity}
        onChangeText={setEditQuantity}
        keyboardType="number-pad"
        accessibilityLabel="Quantity"
      />

      <View style={styles.editorActions}>
        <TouchableOpacity style={styles.editorCancel} onPress={closeEditor}>
          <Text style={styles.editorCancelText}>Cancel</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.editorSave} onPress={saveEditor}>
          <Text style={styles.editorSaveText}>
            {editorFor === 'new' ? 'Add Item' : 'Save'}
          </Text>
        </TouchableOpacity>
      </View>
    </View>
  );

  const Choice = ({
    icon, label, hint, selected, onPress,
  }: { icon: any; label: string; hint: string; selected: boolean; onPress: () => void }) => (
    <TouchableOpacity
      style={[styles.choice, selected && styles.choiceOn]}
      onPress={onPress}
      activeOpacity={0.85}
      accessibilityRole="radio"
      accessibilityState={{ selected }}
      accessibilityLabel={`${label}. ${hint}`}
    >
      <Ionicons name={icon} size={22} color={selected ? COLORS.Surface : COLORS.Primary} />
      <View style={{ flex: 1 }}>
        <Text style={[styles.choiceLabel, selected && styles.choiceLabelOn]}>{label}</Text>
        <Text style={[styles.choiceHint, selected && styles.choiceHintOn]}>{hint}</Text>
      </View>
      {selected ? <Ionicons name="checkmark-circle" size={20} color={COLORS.Surface} /> : null}
    </TouchableOpacity>
  );

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <BusinessHeader title="Scan Order" onBack={() => navigation.goBack()} />

      <ScrollView ref={scroller} contentContainerStyle={styles.scroll}>
        {!!error && (
          <View style={styles.errorBox}>
            <Ionicons name="alert-circle-outline" size={16} color={COLORS.Error} />
            <Text style={styles.errorText}>{error}</Text>
          </View>
        )}

        {/* ---- 1. LAUNDRY TYPE ---- */}
        <Text style={styles.stepLabel}>1 · LAUNDRY TYPE</Text>
        {LAUNDRY.map((option) => (
          <Choice
            key={option.key}
            icon={option.icon}
            label={option.label}
            hint={option.hint}
            selected={laundryType === option.key}
            onPress={() => {
              setLaundryType(option.key);
              // Changing it invalidates anything already read: the items
              // were resolved against the other catalogue.
              setLines([]);
              setPhotos([]);
              setStep('order_type');
            }}
          />
        ))}

        {/* ---- 2. ORDER TYPE ---- */}
        {laundryType ? (
          <>
            <Text style={styles.stepLabel}>2 · ORDER TYPE</Text>
            {ORDER_TYPES.map((option) => (
              <Choice
                key={option.key}
                icon={option.icon}
                label={option.label}
                hint={option.hint}
                selected={orderType === option.key}
                onPress={() => { setOrderType(option.key); setStep('capture'); }}
              />
            ))}
          </>
        ) : null}

        {/* ---- 3. THE PAGE ---- */}
        {laundryType && orderType ? (
          <>
            <Text style={styles.stepLabel}>3 · THE WRITTEN ORDER</Text>

            {/* EVERY SHEET TAKEN SO FAR, each removable on its own. A list
                that runs to three pages is three photos, numbered, so a
                reviewer can tell which sheet a line came off. */}
            {photos.length > 0 ? (
              <ScrollView horizontal showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.thumbRow}>
                {photos.map((photo, index) => (
                  <View key={photo.uri} style={styles.thumbWrap}>
                    <Image source={{ uri: photo.uri }} style={styles.thumb} resizeMode="cover" />
                    <View style={styles.thumbBadge}>
                      <Text style={styles.thumbBadgeText}>{index + 1}</Text>
                    </View>
                    <TouchableOpacity
                      style={styles.thumbRemove}
                      onPress={() => setPhotos((c) => c.filter((_, i) => i !== index))}
                      disabled={reading}
                      accessibilityLabel={`Remove photo ${index + 1}`}
                    >
                      <Ionicons name="close" size={14} color={COLORS.Surface} />
                    </TouchableOpacity>
                  </View>
                ))}
              </ScrollView>
            ) : null}

            {reading ? (
              <View style={styles.reading}>
                <ActivityIndicator size="large" color={COLORS.Primary} />
                <Text style={styles.readingText}>
                  Reading {photos.length} photo{photos.length === 1 ? '' : 's'}…
                </Text>
                {/* Named, because reading a page takes seconds rather than
                    an instant and a spinner with no explanation is how a
                    working request comes to look like a hung one. */}
                <Text style={styles.readingHint}>
                  This can take up to a minute per photo.
                </Text>
              </View>
            ) : (
              <>
                <View style={styles.captureRow}>
                  <TouchableOpacity
                    style={[styles.capture, photos.length >= MAX_PHOTOS && styles.disabled]}
                    onPress={() => pick('camera')}
                    disabled={photos.length >= MAX_PHOTOS}
                  >
                    <Ionicons name="camera-outline" size={20} color={COLORS.Surface} />
                    <Text style={styles.captureText}>
                      {photos.length > 0 ? 'Add Photo' : 'Take Photo'}
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.captureGhost, photos.length >= MAX_PHOTOS && styles.disabled]}
                    onPress={() => pick('library')}
                    disabled={photos.length >= MAX_PHOTOS}
                  >
                    <Ionicons name="image-outline" size={20} color={COLORS.Primary} />
                    <Text style={styles.captureGhostText}>Upload Scan</Text>
                  </TouchableOpacity>
                </View>

                {/* READING IS NOW A DELIBERATE STEP. It used to start the
                    instant a photo was taken, which left no moment in which
                    to add the second sheet. */}
                {photos.length > 0 ? (
                  <TouchableOpacity style={styles.readButton} onPress={read}>
                    <Ionicons name="scan-outline" size={20} color={COLORS.Surface} />
                    <Text style={styles.readButtonText}>
                      READ {photos.length} PHOTO{photos.length === 1 ? '' : 'S'}
                    </Text>
                  </TouchableOpacity>
                ) : null}
              </>
            )}
            <Text style={styles.hint}>
              {photos.length >= MAX_PHOTOS
                ? `That is the most (${MAX_PHOTOS}) photos one order can carry.`
                : 'A straight, well-lit photo of the item list reads best. Add a photo for '
                  + 'each sheet. Handwriting is harder to read than print — check every line '
                  + 'before confirming.'}
            </Text>
          </>
        ) : null}

        {/* ---- 4. REVIEW ---- */}
        {step === 'review' && lines.length > 0 ? (
          <>
            <Text style={styles.stepLabel}>4 · CHECK AND CONFIRM</Text>
            {unresolved > 0 ? (
              <View style={styles.warnBox}>
                <Ionicons name="alert-circle-outline" size={16} color={COLORS.Warning} />
                <Text style={styles.warnText}>
                  {unresolved} line{unresolved === 1 ? '' : 's'} need
                  {unresolved === 1 ? 's' : ''} your attention. Nothing is ordered until
                  you confirm.
                </Text>
              </View>
            ) : null}

            {lines.map((line, index) => {
              const meta = CONFIDENCE_META[line.confidence];
              return (
                <View
                  key={`${line.source_text}-${index}`}
                  style={[styles.line, line.confidence !== 'matched' && styles.lineFlagged]}
                >
                  <View style={styles.lineTop}>
                    <Text style={styles.lineName} numberOfLines={1}>
                      {line.item_name || 'Not recognised'}
                    </Text>
                    <View style={[styles.pill, { backgroundColor: meta.colour }]}>
                      <Text style={styles.pillText}>{meta.label}</Text>
                    </View>
                  </View>

                  {/* WHAT THE PAGE SAID, always shown, so a reviewer checks
                      against the document rather than against the guess. */}
                  <Text style={styles.source}>
                    {/* A line added by hand came off no photo, so it is not
                        labelled with one. */}
                    {photos.length > 1 && line.page >= 1 ? `Photo ${line.page} · ` : ''}
                    “{line.source_text}”
                  </Text>
                  {line.note ? <Text style={styles.note}>{line.note}</Text> : null}

                  <View style={styles.qtyRow}>
                    <Text style={styles.qtyLabel}>Quantity</Text>
                    <TextInput
                      style={styles.qtyInput}
                      value={String(line.quantity)}
                      keyboardType="number-pad"
                      onChangeText={(text) => {
                        const n = Number(text.replace(/[^0-9]/g, ''));
                        update(index, {
                          quantity: Number.isFinite(n) && n > 0 ? n : 1,
                          confidence:
                            line.confidence === 'quantity_unclear' ? 'matched' : line.confidence,
                          note: line.confidence === 'quantity_unclear' ? null : line.note,
                        });
                      }}
                      accessibilityLabel={`Quantity for ${line.item_name}`}
                    />
                    {/* EDIT, beside Remove: the two things that can be done
                        to a line the reader got wrong sit together. */}
                    <TouchableOpacity
                      style={styles.edit}
                      onPress={() => openEditor(index)}
                      accessibilityLabel={`Edit ${line.item_name}`}
                    >
                      <Ionicons name="create-outline" size={18} color={COLORS.Primary} />
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={styles.remove}
                      onPress={() => removeLine(index)}
                      accessibilityLabel={`Remove ${line.item_name}`}
                    >
                      <Ionicons name="trash-outline" size={18} color={COLORS.Error} />
                    </TouchableOpacity>
                  </View>

                  {/* The editor opens INSIDE the card it belongs to, so there
                      is no doubt which line is being changed. */}
                  {editorFor === index ? renderEditor() : null}

                  {/* An ambiguous line offers what else it could be. */}
                  {line.alternatives.length > 0 ? (
                    <View style={styles.optionRow}>
                      <TouchableOpacity
                        style={styles.option}
                        onPress={() => confirmLine(index)}
                      >
                        <Text style={styles.optionText}>{line.item_name}</Text>
                      </TouchableOpacity>
                      {line.alternatives.map((alt) => (
                        <TouchableOpacity
                          key={alt.item_id}
                          style={styles.option}
                          onPress={() => chooseAlternative(index, alt.item_id, alt.item_name)}
                        >
                          <Text style={styles.optionText}>{alt.item_name}</Text>
                        </TouchableOpacity>
                      ))}
                    </View>
                  ) : line.confidence === 'ambiguous' ? (
                    <TouchableOpacity style={styles.confirmLine} onPress={() => confirmLine(index)}>
                      <Text style={styles.confirmLineText}>
                        Yes, this is {line.item_name}
                      </Text>
                    </TouchableOpacity>
                  ) : null}

                  {/* The services this item may be ordered under. */}
                  {line.service_options.length > 0 ? (
                    <View style={styles.optionRow}>
                      {line.service_options.map((service) => {
                        const on = line.service_code === service.code;
                        return (
                          <TouchableOpacity
                            key={service.code}
                            style={[styles.option, on && styles.optionOn]}
                            onPress={() => chooseService(index, service.code, service.name)}
                          >
                            <Text style={[styles.optionText, on && styles.optionTextOn]}>
                              {service.name}
                            </Text>
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                  ) : null}
                </View>
              );
            })}

            {/* ---- ADD AN ITEM THE PAGE DID NOT CARRY ----
                At the END of the list, where a reader arrives having checked
                every line and noticed what is missing. A handwritten sheet
                routinely has a row the reader could not make out at all. */}
            {editorFor === 'new' ? (
              renderEditor()
            ) : (
              <TouchableOpacity
                style={styles.addItem}
                onPress={openAdd}
                accessibilityRole="button"
                accessibilityLabel="Add an item to this order"
              >
                <Ionicons name="add-circle-outline" size={20} color={COLORS.Primary} />
                <Text style={styles.addItemText}>ADD ITEM</Text>
              </TouchableOpacity>
            )}

            {/* A guest order needs to say who for. */}
            {laundryType === 'guest' ? (
              <>
                <Text style={styles.stepLabel}>WHO IS IT FOR</Text>
                <View style={styles.optionRow}>
                  {(['ROOM', 'STAFF'] as const).map((which) => (
                    <TouchableOpacity
                      key={which}
                      style={[styles.option, guestFor === which && styles.optionOn]}
                      onPress={() => setGuestFor(which)}
                    >
                      <Text style={[styles.optionText, guestFor === which && styles.optionTextOn]}>
                        {which === 'ROOM' ? 'A room' : 'Staff'}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>
                {guestFor === 'ROOM' ? (
                  <TextInput
                    style={styles.input}
                    placeholder="Room number"
                    placeholderTextColor={COLORS.TextSecondary}
                    value={guestRoom}
                    onChangeText={setGuestRoom}
                  />
                ) : guestFor === 'STAFF' ? (
                  <TextInput
                    style={styles.input}
                    placeholder="Staff details (optional)"
                    placeholderTextColor={COLORS.TextSecondary}
                    value={guestStaff}
                    onChangeText={setGuestStaff}
                  />
                ) : null}
              </>
            ) : null}

            <TouchableOpacity
              style={[styles.place, (placing || unresolved > 0) && styles.placeDisabled]}
              onPress={place}
              disabled={placing || unresolved > 0}
              accessibilityRole="button"
              accessibilityLabel="Confirm and place this order"
            >
              {placing
                ? <ActivityIndicator color={COLORS.Surface} />
                : <Text style={styles.placeText}>CONFIRM & PLACE ORDER</Text>}
            </TouchableOpacity>

            {/* THE RAW TEXT, last and quiet. It is the evidence behind the
                lines above — useful when a line looks wrong and the reviewer
                wants to know whether the reader or the page is at fault. */}
            {recognised ? (
              <View style={styles.rawBox}>
                <Text style={styles.rawLabel}>WHAT WAS READ</Text>
                <Text style={styles.rawText}>{recognised}</Text>
              </View>
            ) : null}
          </>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.Background },
  scroll: { padding: SPACING.md, gap: SPACING.sm, paddingBottom: SPACING.xxl },

  stepLabel: {
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: TYPOGRAPHY.sizes.xs,
    fontWeight: '800',
    color: COLORS.TextSecondary,
    letterSpacing: 0.6,
    marginTop: SPACING.md,
  },

  choice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
    padding: SPACING.md,
    borderRadius: BORDER_RADIUS.md,
    borderWidth: 1.5,
    borderColor: COLORS.Border,
    backgroundColor: COLORS.Surface,
  },
  choiceOn: { backgroundColor: COLORS.Primary, borderColor: COLORS.PrimaryDark },
  choiceLabel: {
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: TYPOGRAPHY.sizes.base,
    fontWeight: '700',
    color: COLORS.TextPrimary,
  },
  choiceLabelOn: { color: COLORS.Surface },
  choiceHint: {
    fontFamily: TYPOGRAPHY.fontFamily,
    fontSize: TYPOGRAPHY.sizes.xs,
    color: COLORS.TextSecondary,
  },
  choiceHintOn: { color: COLORS.Surface, opacity: 0.9 },

  captureRow: { flexDirection: 'row', gap: SPACING.sm },
  capture: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    minHeight: 48,
    borderRadius: BORDER_RADIUS.sm,
    backgroundColor: COLORS.Primary,
  },
  captureText: {
    fontFamily: TYPOGRAPHY.fontFamily, fontSize: TYPOGRAPHY.sizes.sm,
    fontWeight: '700', color: COLORS.Surface,
  },
  captureGhost: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    minHeight: 48,
    borderRadius: BORDER_RADIUS.sm,
    borderWidth: 1.5,
    borderColor: COLORS.Primary,
    backgroundColor: COLORS.Surface,
  },
  captureGhostText: {
    fontFamily: TYPOGRAPHY.fontFamily, fontSize: TYPOGRAPHY.sizes.sm,
    fontWeight: '700', color: COLORS.Primary,
  },
  thumbRow: { gap: SPACING.sm, paddingVertical: 2 },
  thumbWrap: {
    width: 110, height: 140,
    borderRadius: BORDER_RADIUS.md,
    overflow: 'hidden',
    borderWidth: 1, borderColor: COLORS.Border,
    backgroundColor: COLORS.Surface,
  },
  thumb: { width: '100%', height: '100%' },
  thumbBadge: {
    position: 'absolute', left: 6, top: 6,
    minWidth: 20, height: 20, paddingHorizontal: 5,
    borderRadius: 10, backgroundColor: COLORS.Primary,
    alignItems: 'center', justifyContent: 'center',
  },
  thumbBadgeText: {
    fontFamily: TYPOGRAPHY.fontFamily, fontSize: 11,
    fontWeight: '800', color: COLORS.Surface,
  },
  thumbRemove: {
    position: 'absolute', right: 6, top: 6,
    width: 22, height: 22, borderRadius: 11,
    backgroundColor: COLORS.Error,
    alignItems: 'center', justifyContent: 'center',
  },
  readButton: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    gap: 8, minHeight: 50, marginTop: SPACING.xs,
    borderRadius: BORDER_RADIUS.md, backgroundColor: COLORS.PrimaryDark,
  },
  readButtonText: {
    fontFamily: TYPOGRAPHY.fontFamily, fontSize: TYPOGRAPHY.sizes.sm,
    fontWeight: '800', letterSpacing: 0.5, color: COLORS.Surface,
  },
  disabled: { opacity: 0.45 },
  reading: {
    alignItems: 'center', justifyContent: 'center',
    gap: SPACING.xs, paddingVertical: SPACING.lg,
  },
  readingText: {
    fontFamily: TYPOGRAPHY.fontFamily, fontSize: TYPOGRAPHY.sizes.base,
    fontWeight: '700', color: COLORS.TextPrimary,
  },
  readingHint: {
    fontFamily: TYPOGRAPHY.fontFamily, fontSize: TYPOGRAPHY.sizes.xs,
    color: COLORS.TextSecondary,
  },
  hint: {
    fontFamily: TYPOGRAPHY.fontFamily, fontSize: TYPOGRAPHY.sizes.xs,
    color: COLORS.TextSecondary,
  },

  line: {
    padding: SPACING.sm,
    borderRadius: BORDER_RADIUS.md,
    borderWidth: 1,
    borderColor: COLORS.Border,
    backgroundColor: COLORS.Surface,
    gap: 6,
  },
  lineFlagged: { borderColor: COLORS.Warning, borderWidth: 1.5 },
  lineTop: { flexDirection: 'row', alignItems: 'center', gap: SPACING.xs },
  lineName: {
    flex: 1,
    fontFamily: TYPOGRAPHY.fontFamily, fontSize: TYPOGRAPHY.sizes.base,
    fontWeight: '700', color: COLORS.TextPrimary,
  },
  pill: { borderRadius: 10, paddingHorizontal: 8, paddingVertical: 2 },
  pillText: {
    fontFamily: TYPOGRAPHY.fontFamily, fontSize: 10,
    fontWeight: '800', color: COLORS.Surface,
  },
  source: {
    fontFamily: TYPOGRAPHY.fontFamily, fontSize: TYPOGRAPHY.sizes.xs,
    color: COLORS.TextSecondary, fontStyle: 'italic',
  },
  note: {
    fontFamily: TYPOGRAPHY.fontFamily, fontSize: TYPOGRAPHY.sizes.xs,
    color: COLORS.Warning, fontWeight: '600',
  },
  qtyRow: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm },
  qtyLabel: {
    fontFamily: TYPOGRAPHY.fontFamily, fontSize: TYPOGRAPHY.sizes.sm,
    color: COLORS.TextSecondary, flex: 1,
  },
  qtyInput: {
    width: 70, minHeight: 40, textAlign: 'center',
    borderWidth: 1, borderColor: COLORS.Border, borderRadius: BORDER_RADIUS.sm,
    backgroundColor: COLORS.Background, color: COLORS.TextPrimary,
    fontFamily: TYPOGRAPHY.fontFamily, fontWeight: '700',
  },
  remove: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  edit: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },

  addItem: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    gap: 8, minHeight: 48, marginTop: SPACING.xs,
    borderRadius: BORDER_RADIUS.md,
    borderWidth: 1.5, borderStyle: 'dashed', borderColor: COLORS.Primary,
    backgroundColor: COLORS.Surface,
  },
  addItemText: {
    fontFamily: TYPOGRAPHY.fontFamily, fontSize: TYPOGRAPHY.sizes.sm,
    fontWeight: '800', letterSpacing: 0.5, color: COLORS.Primary,
  },

  editor: {
    marginTop: SPACING.sm, padding: SPACING.sm, gap: 4,
    borderRadius: BORDER_RADIUS.md,
    borderWidth: 1.5, borderColor: COLORS.Primary,
    backgroundColor: COLORS.Background,
  },
  editorTitle: {
    fontFamily: TYPOGRAPHY.fontFamily, fontSize: TYPOGRAPHY.sizes.sm,
    fontWeight: '800', color: COLORS.Primary, marginBottom: 2,
  },
  editorLabel: {
    fontFamily: TYPOGRAPHY.fontFamily, fontSize: TYPOGRAPHY.sizes.xs,
    color: COLORS.TextSecondary,
  },
  editorInput: {
    minHeight: 44, paddingHorizontal: SPACING.sm,
    borderWidth: 1, borderColor: COLORS.Border, borderRadius: BORDER_RADIUS.sm,
    backgroundColor: COLORS.Surface, color: COLORS.TextPrimary,
    fontFamily: TYPOGRAPHY.fontFamily, fontSize: TYPOGRAPHY.sizes.sm,
  },
  editorHint: {
    fontFamily: TYPOGRAPHY.fontFamily, fontSize: TYPOGRAPHY.sizes.xs,
    color: COLORS.TextSecondary, paddingVertical: 4,
  },
  editorPicked: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 4 },
  editorPickedText: {
    flex: 1,
    fontFamily: TYPOGRAPHY.fontFamily, fontSize: TYPOGRAPHY.sizes.xs,
    fontWeight: '700', color: COLORS.Success,
  },
  editorResults: {
    borderRadius: BORDER_RADIUS.sm, borderWidth: 1, borderColor: COLORS.Border,
    backgroundColor: COLORS.Surface, overflow: 'hidden',
  },
  editorResult: {
    paddingHorizontal: SPACING.sm, paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: COLORS.Border,
  },
  editorResultName: {
    fontFamily: TYPOGRAPHY.fontFamily, fontSize: TYPOGRAPHY.sizes.sm,
    fontWeight: '600', color: COLORS.TextPrimary,
  },
  editorResultMeta: {
    fontFamily: TYPOGRAPHY.fontFamily, fontSize: 11, color: COLORS.TextSecondary,
  },
  editorActions: { flexDirection: 'row', gap: SPACING.sm, marginTop: SPACING.sm },
  editorCancel: {
    flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center',
    borderRadius: BORDER_RADIUS.sm, borderWidth: 1.5, borderColor: COLORS.Border,
    backgroundColor: COLORS.Surface,
  },
  editorCancelText: {
    fontFamily: TYPOGRAPHY.fontFamily, fontSize: TYPOGRAPHY.sizes.sm,
    fontWeight: '700', color: COLORS.TextSecondary,
  },
  editorSave: {
    flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center',
    borderRadius: BORDER_RADIUS.sm, backgroundColor: COLORS.Primary,
  },
  editorSaveText: {
    fontFamily: TYPOGRAPHY.fontFamily, fontSize: TYPOGRAPHY.sizes.sm,
    fontWeight: '800', color: COLORS.Surface,
  },

  optionRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  option: {
    paddingHorizontal: SPACING.sm, paddingVertical: 7,
    borderRadius: BORDER_RADIUS.full,
    borderWidth: 1, borderColor: COLORS.Border,
    backgroundColor: COLORS.Background,
  },
  optionOn: { backgroundColor: COLORS.Primary, borderColor: COLORS.PrimaryDark },
  optionText: {
    fontFamily: TYPOGRAPHY.fontFamily, fontSize: TYPOGRAPHY.sizes.xs,
    fontWeight: '600', color: COLORS.TextPrimary,
  },
  optionTextOn: { color: COLORS.Surface },
  confirmLine: {
    alignSelf: 'flex-start',
    paddingHorizontal: SPACING.sm, paddingVertical: 7,
    borderRadius: BORDER_RADIUS.full,
    borderWidth: 1, borderColor: COLORS.Primary,
  },
  confirmLineText: {
    fontFamily: TYPOGRAPHY.fontFamily, fontSize: TYPOGRAPHY.sizes.xs,
    fontWeight: '700', color: COLORS.Primary,
  },

  input: {
    minHeight: 46, paddingHorizontal: SPACING.sm,
    borderWidth: 1, borderColor: COLORS.Border, borderRadius: BORDER_RADIUS.sm,
    backgroundColor: COLORS.Surface, color: COLORS.TextPrimary,
    fontFamily: TYPOGRAPHY.fontFamily,
  },

  place: {
    minHeight: 52, alignItems: 'center', justifyContent: 'center',
    borderRadius: BORDER_RADIUS.md, backgroundColor: COLORS.Primary,
    marginTop: SPACING.md,
  },
  placeDisabled: { opacity: 0.5 },
  placeText: {
    fontFamily: TYPOGRAPHY.fontFamily, fontSize: TYPOGRAPHY.sizes.base,
    fontWeight: '800', color: COLORS.Surface,
  },

  errorBox: {
    flexDirection: 'row', alignItems: 'center', gap: SPACING.xs,
    padding: SPACING.sm, borderRadius: BORDER_RADIUS.sm,
    backgroundColor: '#FDECEC',
  },
  errorText: {
    flex: 1,
    fontFamily: TYPOGRAPHY.fontFamily, fontSize: TYPOGRAPHY.sizes.xs,
    color: COLORS.Error,
  },
  warnBox: {
    flexDirection: 'row', alignItems: 'center', gap: SPACING.xs,
    padding: SPACING.sm, borderRadius: BORDER_RADIUS.sm,
    backgroundColor: '#FFF7E6',
  },
  warnText: {
    flex: 1,
    fontFamily: TYPOGRAPHY.fontFamily, fontSize: TYPOGRAPHY.sizes.xs,
    color: COLORS.TextPrimary,
  },

  rawBox: {
    marginTop: SPACING.lg, padding: SPACING.sm,
    borderRadius: BORDER_RADIUS.sm, backgroundColor: COLORS.Surface,
    borderWidth: 1, borderColor: COLORS.Border,
  },
  rawLabel: {
    fontFamily: TYPOGRAPHY.fontFamily, fontSize: 10,
    fontWeight: '800', color: COLORS.TextSecondary, marginBottom: 4,
  },
  rawText: {
    fontFamily: TYPOGRAPHY.fontFamily, fontSize: TYPOGRAPHY.sizes.xs,
    color: COLORS.TextSecondary,
  },
});
