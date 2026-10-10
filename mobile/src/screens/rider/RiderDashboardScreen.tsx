import React, { useCallback, useEffect, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  StatusBar,
  Switch,
  RefreshControl,
  Alert,
  ActivityIndicator,
} from 'react-native';
/*
 * SafeAreaView FROM THE CONTEXT PACKAGE, not from react-native.
 *
 * React Native's own SafeAreaView is IOS-ONLY — on Android it renders a plain
 * View and applies no inset at all, which is why this header sat under the
 * status bar. Every other screen in the app already imports it from here; the
 * rider screens were the exception.
 */
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useNavigation, useFocusEffect } from '@react-navigation/native';

import { COLORS, SPACING, TYPOGRAPHY, BORDER_RADIUS, SHADOWS } from '../../constants/theme';
import useRiderStore from '../../store/riderStore';
import { useAuthStore } from '../../store/authStore';
import { BatchItem, DoorTicket, HeldJob, JobOffer, RiderJob } from '../../services/riderApi';
import JobScheduleLine from '../../components/rider/JobScheduleLine';
import { canRouteTo, openGoogleMapsRoute } from '../../utils/navigation';

/**
 * The rider's home.
 *
 * Three things, in the order a rider needs them:
 *
 *   1. The duty switch. Everything else depends on it, so it is first and
 *      it is large. Off duty, no offers arrive and no position is sent.
 *   2. Offers waiting for an answer, each with a live countdown. These are
 *      the only time-critical thing on the screen.
 *   3. Jobs already accepted, to get back to.
 *
 * The day's counts sit under those rather than above: they are satisfying
 * to look at and never urgent.
 */
export default function RiderDashboardScreen() {
  const navigation = useNavigation<any>();

  const profile = useRiderStore((s) => s.profile);
  const summary = useRiderStore((s) => s.summary);
  const offers = useRiderStore((s) => s.offers);
  const activeJobs = useRiderStore((s) => s.activeJobs);
  const heldJobs = useRiderStore((s) => s.heldJobs);
  const isLoading = useRiderStore((s) => s.isLoading);
  const isTogglingDuty = useRiderStore((s) => s.isTogglingDuty);
  const error = useRiderStore((s) => s.error);

  const loadDashboard = useRiderStore((s) => s.loadDashboard);
  const goOnline = useRiderStore((s) => s.goOnline);
  const goOffline = useRiderStore((s) => s.goOffline);
  const acceptOffer = useRiderStore((s) => s.acceptOffer);
  // The two acceptance actions are no longer called from here — the Accept
  // Order section inside the order owns them now. `awaitingTicket` below is
  // still read, because the ticket a rider raises in the order is waited on
  // from this screen.
  const awaitingTicket = useRiderStore((s) => s.awaitingTicket);
  const isSubmittingDoorChoice = useRiderStore((s) => s.isSubmittingDoorChoice);
  const pollAwaitingTicket = useRiderStore((s) => s.pollAwaitingTicket);
  const clearAwaitingTicket = useRiderStore((s) => s.clearAwaitingTicket);
  const holdOffer = useRiderStore((s) => s.holdOffer);
  const declineOffer = useRiderStore((s) => s.declineOffer);
  const startHeldJob = useRiderStore((s) => s.startHeldJob);
  const dropAtFacility = useRiderStore((s) => s.dropAtFacility);
  const stopWatch = useRiderStore((s) => s.stopWatch);

  const logout = useAuthStore((s: any) => s.logout);

  const [refreshing, setRefreshing] = useState(false);

  useFocusEffect(
    useCallback(() => {
      loadDashboard();
    }, [loadDashboard])
  );

  // Timers must not outlive the screen that started them.
  useEffect(() => () => stopWatch(), [stopWatch]);

  const onRefresh = async () => {
    setRefreshing(true);
    await loadDashboard();
    setRefreshing(false);
  };

  const handleDutyToggle = async (next: boolean) => {
    if (next) {
      const result = await goOnline();
      if (!result.ok && result.message) {
        Alert.alert('Cannot go online', result.message);
      }
    } else {
      await goOffline();
    }
  };

  /**
   * ACCEPT CLAIMS THE JOB. IT DOES NOT ACCEPT THE ORDER.
   *
   * Those were the same act until now, and the counting choice sat beside
   * this button as a second, optional card — so a rider could take the job
   * with this and never answer the counting question at all.
   *
   * Claiming and accepting are now separate: this wins the race for the job
   * and opens it, and the Accept Order section INSIDE the order is what
   * records how the load was taken. The server refuses to move a business
   * job out of ASSIGNED until that section has been completed, so there is
   * no path onward that skips it.
   */
  const handleAccept = async (offer: JobOffer) => {
    // Offers still waiting besides this one, counted before the list changes.
    const othersWaiting = offers.filter((o) => o.job_id !== offer.job_id).length;
    const result = await acceptOffer(offer.job_id);
    if (result.ok) {
      /*
       * SEVERAL ORDERS ON ONE RIDE. With more offers waiting, the rider stays
       * here to accept them too (each offer lapses on its own timer); every
       * accepted order is listed separately under "Your jobs" and opened from
       * there. With nothing else waiting, the order opens as it always has.
       */
      if (othersWaiting > 0) {
        Alert.alert(
          'Order accepted',
          `${offer.order_number} is now yours. ${othersWaiting} more offer` +
            `${othersWaiting === 1 ? ' is' : 's are'} waiting — you can accept ` +
            `${othersWaiting === 1 ? 'it' : 'them'} too and handle them on the same ride.`,
          [
            { text: 'Keep accepting', style: 'cancel' },
            {
              text: 'Open order',
              onPress: () => navigation.navigate('RiderJobDetails', { jobId: offer.job_id }),
            },
          ]
        );
      } else {
        navigation.navigate('RiderJobDetails', { jobId: offer.job_id });
      }
    } else {
      Alert.alert('Job unavailable', result.message);
    }
  };

  const handleHold = async (offer: JobOffer) => {
    const result = await holdOffer(offer.job_id);
    if (!result.ok) Alert.alert('Job unavailable', result.message);
  };

  const handleStartHeld = async (job: HeldJob) => {
    const result = await startHeldJob(job.job_id);
    if (result.ok) {
      navigation.navigate('RiderJobDetails', { jobId: job.job_id });
    } else {
      Alert.alert('Could not start', result.message);
    }
  };

  const handleDropOff = () => {
    Alert.alert(
      'Drop off at facility?',
      'This confirms your collected pickups have reached the facility.',
      [
        { text: 'Not yet', style: 'cancel' },
        {
          text: 'Confirm drop-off',
          onPress: async () => {
            const result = await dropAtFacility();
            Alert.alert(result.ok ? 'Dropped off' : 'Could not drop off', result.message);
          },
        },
      ]
    );
  };

  /*
   * THE WAIT.
   *
   * Polls the ticket every 5 seconds while one is pending. Polling rather
   * than listening because the app has no socket client — the same reason
   * the offer watch in `riderStore` polls.
   *
   * Keyed on the ticket id and its status so the interval is torn down the
   * moment the answer arrives, rather than running on against a ticket that
   * is already accepted.
   */
  useEffect(() => {
    if (!awaitingTicket || awaitingTicket.status !== 'PENDING') return;

    const timer = setInterval(() => {
      void pollAwaitingTicket();
    }, 5000);

    return () => clearInterval(timer);
  }, [awaitingTicket?.ticket_id, awaitingTicket?.status, pollAwaitingTicket]);

  /*
   * The release. The business has accepted, so the rider is told what was
   * sent on their behalf and handed into the ordinary job workflow — which is
   * the same screen the counted path goes to.
   */
  useEffect(() => {
    if (!awaitingTicket || awaitingTicket.status !== 'ACCEPTED') return;

    const jobId = awaitingTicket.job_id;
    clearAwaitingTicket();

    Alert.alert(
      'Business accepted',
      'They have been sent: "Any Mismatch will be communicated. Note Physical verification will be done at Swachham"',
      [{ text: 'Continue', onPress: () => navigation.navigate('RiderJobDetails', { jobId }) }]
    );
  }, [awaitingTicket?.status, awaitingTicket?.job_id, clearAwaitingTicket, navigation]);

  /*
   * The refusal. The uncounted answer is withdrawn on the server, so the
   * order's Accept Order step is open again — with counting as the only way
   * on. The rider is taken straight there.
   */
  useEffect(() => {
    if (!awaitingTicket || awaitingTicket.status !== 'REJECTED') return;

    const jobId = awaitingTicket.job_id;
    clearAwaitingTicket();

    Alert.alert(
      'Business rejected',
      'They did not agree to this order being collected without counting. Count every item and submit the check to continue.',
      [{ text: 'Count items', onPress: () => navigation.navigate('RiderJobDetails', { jobId }) }]
    );
  }, [awaitingTicket?.status, awaitingTicket?.job_id, clearAwaitingTicket, navigation]);

  const isOnline = Boolean(profile?.is_online);
  const carryingJobs = summary?.carrying_jobs ?? 0;

  return (
    <SafeAreaView style={styles.container}>
      <StatusBar barStyle="dark-content" backgroundColor={COLORS.Background} />

      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
      >
        {/* ---------- HEADER ---------- */}
        <View style={styles.header}>
          <View style={{ flex: 1 }}>
            <Text style={styles.greeting}>
              {profile?.name ? `Hi, ${profile.name}` : 'Rider'}
            </Text>
            <Text style={styles.subGreeting}>
              {profile?.vehicle_number || 'No vehicle on file'}
            </Text>
          </View>

          <TouchableOpacity
            onPress={() =>
              Alert.alert('Sign out', 'Sign out of Swachham?', [
                { text: 'Cancel', style: 'cancel' },
                {
                  text: 'Sign out',
                  style: 'destructive',
                  onPress: async () => {
                    stopWatch();
                    await logout?.();
                  },
                },
              ])
            }
            style={styles.iconButton}
            accessibilityLabel="Sign out"
          >
            <Ionicons name="log-out-outline" size={22} color={COLORS.TextSecondary} />
          </TouchableOpacity>
        </View>

        {/* ---------- DUTY SWITCH ---------- */}
        <View style={[styles.dutyCard, isOnline ? styles.dutyCardOn : styles.dutyCardOff]}>
          <View style={{ flex: 1 }}>
            <Text style={[styles.dutyTitle, isOnline && styles.dutyTitleOn]}>
              {isOnline ? 'You are online' : 'You are offline'}
            </Text>
            <Text style={[styles.dutyBody, isOnline && styles.dutyBodyOn]}>
              {isOnline
                ? 'Pickups near you will be offered here.'
                : 'Go online to start receiving pickups near you.'}
            </Text>
          </View>

          {isTogglingDuty ? (
            <ActivityIndicator color={isOnline ? '#fff' : COLORS.Primary} />
          ) : (
            <Switch
              value={isOnline}
              onValueChange={handleDutyToggle}
              trackColor={{ false: COLORS.Border, true: COLORS.Accent }}
              thumbColor={isOnline ? '#fff' : '#f4f3f4'}
            />
          )}
        </View>

        {error ? (
          <View style={styles.errorBanner}>
            <Ionicons name="alert-circle-outline" size={18} color={COLORS.Error} />
            <Text style={styles.errorText}>{error}</Text>
          </View>
        ) : null}

        {/* ---------- COLLECTED, NOT YET AT THE FACILITY ----------
            Shown only while the rider is actually carrying something. There
            is no capacity meter: how much a rider can take is their call,
            not a number the server keeps. */}
        {carryingJobs > 0 ? (
          <View style={styles.loadCard}>
            <View style={styles.loadTop}>
              <Text style={styles.loadTitle}>With you now</Text>
              <Text style={styles.loadFigure}>{carryingJobs}</Text>
            </View>

            <Text style={styles.loadHint}>
              {carryingJobs} pickup{carryingJobs === 1 ? '' : 's'} collected, not yet at the facility
            </Text>

            <TouchableOpacity style={styles.dropButton} onPress={handleDropOff} activeOpacity={0.85}>
              <Ionicons name="business-outline" size={18} color="#fff" />
              <Text style={styles.dropText}>Drop off at facility</Text>
            </TouchableOpacity>
          </View>
        ) : null}

        {/* ---------- ON HOLD ----------
            Jobs the rider claimed but deferred because the bike was full. */}
        {heldJobs.length > 0 ? (
          <>
            <SectionHeading
              title="On hold"
              count={heldJobs.length}
              hint="Yours until the timer runs out"
            />
            {heldJobs.map((job) => (
              <HeldCard key={job.job_id} job={job} onStart={() => handleStartHeld(job)} />
            ))}
          </>
        ) : null}

        {/*
          * ---------- WAITING ON A BUSINESS ----------
          *
          * Above the offers because it is the only thing on the screen the
          * rider cannot act on and must not walk away from.
          */}
        {awaitingTicket && awaitingTicket.status === 'PENDING' ? (
          <AwaitingBusinessCard ticket={awaitingTicket} />
        ) : null}

        {/* ---------- OFFERS ---------- */}
        <SectionHeading
          title="Offers"
          hint={isOnline ? 'First to accept takes the job' : undefined}
          count={offers.length}
        />

        {offers.length === 0 ? (
          <EmptyState
            icon={isOnline ? 'time-outline' : 'moon-outline'}
            text={
              isOnline
                ? 'No offers right now. You will be alerted when an order is confirmed nearby.'
                : 'Go online to receive offers.'
            }
          />
        ) : (
          offers.map((offer) => (
            <View key={offer.offer_id}>
              {/*
                * ONE ANSWER PER OFFER NOW.
                *
                * The door acceptance card used to sit here, below the offer,
                * giving a business order two ways to be taken — and the plain
                * Accept above it was the one that skipped counting. The
                * counting choice has moved inside the order, where it is
                * compulsory, so this card is the whole of the offer.
                */}
              <OfferCard
                offer={offer}
                onAccept={() => handleAccept(offer)}
                onHold={() => handleHold(offer)}
                onDecline={() => declineOffer(offer.job_id)}
              />
            </View>
          ))
        )}

        {/* ---------- ACTIVE JOBS ---------- */}
        <SectionHeading
          title="Your jobs"
          count={activeJobs.length}
          hint={
            activeJobs.length > 1
              ? (() => {
                  const p = activeJobs.filter((j) => j.job_type === 'PICKUP').length;
                  const d = activeJobs.length - p;
                  return `${p} pickup${p === 1 ? '' : 's'} · ${d} deliver${d === 1 ? 'y' : 'ies'}`;
                })()
              : undefined
          }
        />

        {activeJobs.length === 0 ? (
          <EmptyState icon="cube-outline" text="Nothing on your plate right now." />
        ) : (
          activeJobs.map((job) => (
            <JobCard
              key={job.job_id}
              job={job}
              onPress={() => navigation.navigate('RiderJobDetails', { jobId: job.job_id })}
            />
          ))
        )}

        {/* ---------- TODAY ---------- */}
        <SectionHeading title="Today" />

        <View style={styles.statRow}>
          <StatTile label="Pickups" value={summary?.today.pickups ?? 0} />
          <StatTile label="Deliveries" value={summary?.today.deliveries ?? 0} />
          <StatTile label="All time" value={summary?.lifetime.completed ?? 0} />
        </View>

        {isLoading && !refreshing ? (
          <ActivityIndicator style={{ marginTop: SPACING.lg }} color={COLORS.Primary} />
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

/* =====================================================
 * OFFER CARD
 * ===================================================== */

/**
 * One offer, with the seconds it has left.
 *
 * The countdown is computed from `expires_at` rather than counted down from a
 * fixed number, so a card that was on screen while the phone slept shows the
 * truth when it wakes rather than a number that kept ticking in a dream.
 */
/*
 * THE ACCEPT CARD USED TO LIVE HERE.
 *
 * It has moved into the order — `AcceptOrderSection` in
 * RiderJobDetailsScreen — because sitting here, beside the offer card's own
 * Accept button, it was optional: a rider could take a business job with the
 * plain Accept and never answer the counting question. Inside the order it
 * gates every onward action, and the server refuses to move a business job
 * out of ASSIGNED until it has been completed.
 *
 * The waiting card below stays. The uncounted path still raises a ticket,
 * and a rider who closed the app mid-wait still needs to come back to it.
 */
/**
 * The waiting card.
 *
 * Says who is being waited on and what happens next, because a rider standing
 * at a door with the bags needs to know this is progress and not a hang. It
 * has no dismiss: the wait is the workflow, and the card clears itself when
 * the business answers.
 */
function AwaitingBusinessCard({ ticket }: { ticket: DoorTicket }) {
  return (
    <View style={styles.awaitCard}>
      <View style={styles.awaitTop}>
        <ActivityIndicator size="small" color={COLORS.Warning} />
        <Text style={styles.awaitTitle}>Waiting for the business</Text>
      </View>

      <Text style={styles.awaitBody}>
        A ticket was raised for order {ticket.order_number || ticket.order_id} because the load was
        not counted. You can continue once the business accepts it.
      </Text>
    </View>
  );
}

function OfferCard({
  offer,
  onAccept,
  onHold,
  onDecline,
}: {
  offer: JobOffer;
  onAccept: () => void;
  onHold: () => void;
  onDecline: () => void;
}) {
  /*
   * Counts down from the SERVER's number of seconds, not from a timestamp.
   *
   * The server sends how long is left; the card ticks that down locally and
   * each poll re-seeds it with the server's fresh figure. Nothing here depends
   * on the phone's clock agreeing with the server's, which is what an
   * `expires_at` comparison would have required.
   */
  /*
   * OPEN UNTIL ITS TIME SLOT ENDS. Every eligible rider sees the request
   * while its slot is current, so the card counts down to the end of the
   * slot (null: no slot, open until someone accepts). An older server sends
   * only the 90-second offer timer, which is used as before.
   */
  const slotTimed = offer.slot_ends_in_seconds !== undefined;
  const startingSeconds = slotTimed ? offer.slot_ends_in_seconds ?? null : offer.expires_in_seconds;
  const [secondsLeft, setSecondsLeft] = useState<number | null>(startingSeconds);

  useEffect(() => {
    setSecondsLeft(startingSeconds);
    if (startingSeconds === null) return;
    const timer = setInterval(
      () => setSecondsLeft((n) => (n === null ? null : Math.max(0, n - 1))),
      1000
    );
    return () => clearInterval(timer);
  }, [startingSeconds, offer.offer_id]);

  const expired = secondsLeft !== null && secondsLeft <= 0;

  return (
    <View style={[styles.offerCard, expired && styles.offerCardExpired]}>
      <View style={styles.offerTop}>
        <View style={styles.offerBadge}>
          <Ionicons
            name={offer.job_type === 'PICKUP' ? 'arrow-up-circle' : 'arrow-down-circle'}
            size={16}
            color={COLORS.Primary}
          />
          <Text style={styles.offerBadgeText}>
            {/*
              DISPATCH, not DELIVERY — the word the operation uses. The stored
              `job_type` is still 'DELIVERY'; renaming the enum would touch
              every reader for no functional gain, so the change is here, at
              the only place a rider reads it.
            */}
            {offer.job_type === 'PICKUP' ? 'PICKUP' : 'DISPATCH'}
          </Text>
        </View>

        <View style={[styles.countdown, expired && styles.countdownExpired]}>
          <Text style={[styles.countdownText, expired && styles.countdownTextExpired]}>
            {slotTimed
              ? expired
                ? 'Slot over'
                : secondsLeft === null
                  ? 'Open'
                  : timeLeftLabel(secondsLeft)
              : expired
                ? 'Expired'
                : `${secondsLeft}s`}
          </Text>
        </View>
      </View>

      <View style={styles.offerHeadline}>
        <Text style={styles.offerDistance}>{offer.distance_label}</Text>
        {offer.weight_kg > 0 ? (
          <Text style={styles.offerWeight}>{offer.weight_kg} kg</Text>
        ) : null}
      </View>
      {/*
        WHO THE JOB IS FOR, above the address.

        An address alone tells a rider where to go but not who to ask for,
        and in a town where several hotels share a road it does not even
        settle which gate. `contact_name` is already resolved for this:
        `dispatch.service` fills it with the ESTABLISHMENT name on a business
        order and the customer's name on a customer one, so nothing is
        decided here beyond showing it.

        The address stays exactly where it was. When there is no name -- an
        older job, or a customer account with none on file -- the card reads
        as it always did.
      */}
      {offer.contact_name ? (
        <Text style={styles.offerName} numberOfLines={1}>
          {offer.contact_name}
        </Text>
      ) : null}
      <Text style={styles.offerAddress} numberOfLines={2}>
        {offer.address_text || 'Address will be shown once accepted'}
      </Text>

      <Text style={styles.offerMeta}>
        {offer.order_number}
        {offer.is_batch ? '' : ` · ${offer.item_count} item${offer.item_count === 1 ? '' : 's'}`}
      </Text>
      {/* A batch: what THIS batch dispatched, with the order's own total. */}
      <BatchBox job={offer} />

      {/*
        WHEN IT IS DUE, under what and where it is.

        An offer card already said how far away the job was and how heavy it
        was; the one thing a rider weighing "can I take this too?" also needs
        is when it is promised. Both legs, because a pickup due now whose
        delivery is tomorrow morning is a different job from one going back out
        this afternoon.
      */}
      <JobScheduleLine
        pickupDate={offer.assigned_pickup_date}
        pickupTime={offer.assigned_pickup_time}
        deliveryDate={offer.delivery_date}
        deliveryTimeStart={offer.delivery_time_start}
        deliveryTimeEnd={offer.delivery_time_end}
      />


      {/*
        THREE ANSWERS, not two.

        Pass gives the job away. Hold keeps it reserved for this rider until
        they are ready for it. Accept takes it now.

        The app does not steer between them. Whether a second pickup is
        possible depends on what is already on the vehicle and how far the
        rider is from finishing it -- things only the rider can see -- so all
        three are presented plainly and the judgement stays with them.
      */}
      <View style={styles.offerActions}>
        <TouchableOpacity style={styles.declineButton} onPress={onDecline} activeOpacity={0.85}>
          <Text style={styles.declineText}>Pass</Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.holdButton, expired && styles.buttonDisabled]}
          onPress={onHold}
          disabled={expired}
          activeOpacity={0.85}
        >
          <Ionicons name="pause-circle-outline" size={17} color={COLORS.Primary} />
          <Text style={styles.holdText}>Hold</Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.acceptButton, expired && styles.buttonDisabled]}
          onPress={onAccept}
          disabled={expired}
          activeOpacity={0.85}
        >
          <Ionicons name="checkmark" size={18} color="#fff" />
          <Text style={styles.acceptText}>Accept</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

/** "1 h 20 min left", "35 min left", "40s left" — time until the slot ends. */
function timeLeftLabel(seconds: number): string {
  if (seconds >= 3600) {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    return `${h} h${m ? ` ${m} min` : ''} left`;
  }
  if (seconds >= 60) return `${Math.floor(seconds / 60)} min left`;
  return `${seconds}s left`;
}

/**
 * WHAT THIS BATCH DISPATCHED, on a rider's request or job card.
 *
 * Shown only for a dispatch the Sorter sent as one of several batches. The
 * count is THIS batch's own — its items and quantities added up — never the
 * whole order's; the order's total is kept underneath as "Order total", and
 * the order number stays on the card above. Nothing is shown for a pickup or
 * a dispatch of the whole order at once.
 */
function BatchBox({
  job,
}: {
  job: {
    is_batch?: boolean;
    dispatch_round?: number;
    batch_items?: BatchItem[];
    batch_quantity?: number | null;
    batch_item_count?: number | null;
    total_quantity?: number;
  };
}) {
  if (!job.is_batch) return null;
  const items = job.batch_items || [];
  // Counted from the batch's own lines; the server's figures when the lines
  // are not available.
  const pieces = items.length
    ? items.reduce((sum, item) => sum + item.quantity, 0)
    : job.batch_quantity ?? 0;
  const lines = items.length ? items.length : job.batch_item_count ?? 0;
  return (
    <View style={styles.batchBox}>
      <Text style={styles.batchTitle}>
        BATCH {job.dispatch_round ?? 1} · DISPATCHED {pieces} PC{pieces === 1 ? '' : 'S'} ·{' '}
        {lines} ITEM{lines === 1 ? '' : 'S'}
      </Text>
      {items.map((item) => (
        <View key={item.order_item_id} style={styles.batchRow}>
          <Text style={styles.batchItem} numberOfLines={1}>
            {item.item_name}
          </Text>
          <Text style={styles.batchQty}>×{item.quantity}</Text>
        </View>
      ))}
      {job.total_quantity ? (
        <Text style={styles.batchTotal}>Order total: {job.total_quantity} pcs</Text>
      ) : null}
    </View>
  );
}

/* =====================================================
 * HELD CARD
 * ===================================================== */

/**
 * A job the rider parked because the bike was full.
 *
 * The reclaim countdown is shown rather than hidden: a hold is not forever,
 * and a rider should learn that from the card, not from it disappearing.
 */
function HeldCard({ job, onStart }: { job: HeldJob; onStart: () => void }) {
  return (
    <View style={styles.heldCard}>
      <View style={styles.offerTop}>
        <View style={styles.offerBadge}>
          <Ionicons name="pause-circle" size={16} color={COLORS.Warning} />
          <Text style={styles.heldBadgeText}>ON HOLD</Text>
        </View>
        <Text style={styles.heldTimer}>
          {job.reclaim_in_minutes > 0
            ? `${job.reclaim_in_minutes} min left`
            : 'Being reassigned'}
        </Text>
      </View>

      {/* The name leads and the address follows it, the same way the offer
          card reads. See the note there. */}
      <Text style={styles.jobTitle} numberOfLines={2}>
        {job.contact_name || job.address_text || job.order_number}
      </Text>
      {job.contact_name && job.address_text ? (
        <Text style={styles.jobAddress} numberOfLines={2}>
          {job.address_text}
        </Text>
      ) : null}
      <Text style={styles.jobMeta}>{job.order_number}</Text>
      <BatchBox job={job} />
      {/* The same schedule the offer card showed, so parking a job does not
          lose the one fact that decides when to come back for it. */}
      <JobScheduleLine
        pickupDate={job.assigned_pickup_date}
        pickupTime={job.assigned_pickup_time}
        deliveryDate={job.delivery_date}
        deliveryTimeStart={job.delivery_time_start}
        deliveryTimeEnd={job.delivery_time_end}
      />

      <TouchableOpacity style={styles.startHeldButton} onPress={onStart} activeOpacity={0.85}>
        <Ionicons name="play" size={16} color="#fff" />
        <Text style={styles.startHeldText}>Start this now</Text>
      </TouchableOpacity>
    </View>
  );
}

/* =====================================================
 * JOB CARD
 * ===================================================== */

const JOB_STATUS_LABEL: Record<string, string> = {
  ASSIGNED: 'Accepted',
  EN_ROUTE: 'On the way',
  ARRIVED: 'At the door',
  COLLECTED: 'On your bike',
  HELD: 'On hold',
};

function JobCard({ job, onPress }: { job: RiderJob; onPress: () => void }) {
  const target = {
    latitude: job.latitude,
    longitude: job.longitude,
    addressText: job.address_text,
  };

  return (
    <TouchableOpacity style={styles.jobCard} onPress={onPress} activeOpacity={0.85}>
      <View style={styles.jobIcon}>
        <Ionicons
          name={job.job_type === 'PICKUP' ? 'arrow-up-circle-outline' : 'arrow-down-circle-outline'}
          size={22}
          color={COLORS.Primary}
        />
      </View>

      <View style={{ flex: 1 }}>
        {/* The name leads and the address follows it, the same way the offer
            card reads. See the note there. */}
        <Text style={styles.jobTitle} numberOfLines={1}>
          {job.contact_name || job.address_text || job.order_number}
        </Text>
        {job.contact_name && job.address_text ? (
          <Text style={styles.jobAddress} numberOfLines={1}>
            {job.address_text}
          </Text>
        ) : null}
        <Text style={styles.jobMeta}>
          {job.job_type === 'PICKUP' ? 'Pickup' : 'Delivery'} · {job.order_number} ·{' '}
          {JOB_STATUS_LABEL[job.status] || job.status}
          {!job.is_batch && job.item_count
            ? ` · ${job.item_count} item${job.item_count === 1 ? '' : 's'}`
            : ''}
        </Text>
        <BatchBox job={job} />
        {/* Both legs on the accepted job too — this is the card a rider works
            their round from, so it is where the times matter most. */}
        <JobScheduleLine
          pickupDate={job.assigned_pickup_date}
          pickupTime={job.assigned_pickup_time}
          deliveryDate={job.delivery_date}
          deliveryTimeStart={job.delivery_time_start}
          deliveryTimeEnd={job.delivery_time_end}
        />
      </View>

      {/*
        Routing without opening the job first.
        A rider glancing at the list on a handlebar mount should be able to
        set off in one tap. `stopPropagation` keeps the tap off the card,
        which would otherwise navigate into the detail screen underneath.
      */}
      {canRouteTo(target) ? (
        <TouchableOpacity
          style={styles.jobNavButton}
          onPress={(event) => {
            event.stopPropagation();
            void openGoogleMapsRoute(target);
          }}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          accessibilityLabel={`Navigate to ${job.address_text || job.order_number}`}
        >
          <Ionicons name="navigate" size={18} color="#fff" />
        </TouchableOpacity>
      ) : null}

      <Ionicons name="chevron-forward" size={20} color={COLORS.TextSecondary} />
    </TouchableOpacity>
  );
}

/* =====================================================
 * SMALL PIECES
 * ===================================================== */

function SectionHeading({
  title,
  count,
  hint,
}: {
  title: string;
  count?: number;
  hint?: string;
}) {
  return (
    <View style={styles.sectionHeading}>
      <Text style={styles.sectionTitle}>
        {title}
        {typeof count === 'number' && count > 0 ? ` (${count})` : ''}
      </Text>
      {hint ? <Text style={styles.sectionHint}>{hint}</Text> : null}
    </View>
  );
}

function EmptyState({ icon, text }: { icon: any; text: string }) {
  return (
    <View style={styles.empty}>
      <Ionicons name={icon} size={26} color={COLORS.TextSecondary} />
      <Text style={styles.emptyText}>{text}</Text>
    </View>
  );
}

function StatTile({ label, value }: { label: string; value: number }) {
  return (
    <View style={styles.statTile}>
      <Text style={styles.statValue}>{value}</Text>
      <Text style={styles.statLabel}>{label}</Text>
    </View>
  );
}

/* =====================================================
 * STYLES
 * ===================================================== */

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.Background },
  content: { padding: SPACING.md, paddingBottom: SPACING.xxl },

  header: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: SPACING.md,
  },
  greeting: {
    fontSize: TYPOGRAPHY.sizes.xxl,
    fontWeight: TYPOGRAPHY.weights.bold,
    color: COLORS.TextPrimary,
  },
  subGreeting: {
    fontSize: TYPOGRAPHY.sizes.sm,
    color: COLORS.TextSecondary,
    marginTop: 2,
  },
  iconButton: { padding: SPACING.sm },

  dutyCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.md,
    borderRadius: BORDER_RADIUS.lg,
    padding: SPACING.md,
    marginBottom: SPACING.md,
    ...SHADOWS.light,
  },
  dutyCardOn: { backgroundColor: COLORS.Primary },
  dutyCardOff: { backgroundColor: COLORS.Surface, borderWidth: 1, borderColor: COLORS.Border },
  dutyTitle: {
    fontSize: TYPOGRAPHY.sizes.lg,
    fontWeight: TYPOGRAPHY.weights.bold,
    color: COLORS.TextPrimary,
  },
  dutyTitleOn: { color: '#fff' },
  dutyBody: {
    fontSize: TYPOGRAPHY.sizes.sm,
    color: COLORS.TextSecondary,
    marginTop: 3,
  },
  dutyBodyOn: { color: 'rgba(255,255,255,0.85)' },

  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
    backgroundColor: '#FDECEC',
    borderRadius: BORDER_RADIUS.md,
    padding: SPACING.sm,
    marginBottom: SPACING.md,
  },
  errorText: { flex: 1, color: COLORS.Error, fontSize: TYPOGRAPHY.sizes.sm },

  sectionHeading: {
    marginTop: SPACING.md,
    marginBottom: SPACING.sm,
  },
  sectionTitle: {
    fontSize: TYPOGRAPHY.sizes.lg,
    fontWeight: TYPOGRAPHY.weights.semibold,
    color: COLORS.TextPrimary,
  },
  sectionHint: {
    fontSize: TYPOGRAPHY.sizes.xs,
    color: COLORS.TextSecondary,
    marginTop: 2,
  },

  // ---- load / capacity ----
  loadCard: {
    backgroundColor: COLORS.Surface,
    borderRadius: BORDER_RADIUS.lg,
    borderWidth: 1,
    borderColor: COLORS.Border,
    padding: SPACING.md,
    marginBottom: SPACING.md,
    ...SHADOWS.light,
  },
  loadTop: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
  },
  loadTitle: {
    fontSize: TYPOGRAPHY.sizes.base,
    fontWeight: TYPOGRAPHY.weights.semibold,
    color: COLORS.TextPrimary,
  },
  loadFigure: {
    fontSize: TYPOGRAPHY.sizes.lg,
    fontWeight: TYPOGRAPHY.weights.bold,
    color: COLORS.Primary,
    fontVariant: ['tabular-nums'],
  },
  loadHint: {
    fontSize: TYPOGRAPHY.sizes.xs,
    color: COLORS.TextSecondary,
    marginTop: SPACING.sm,
  },
  dropButton: {
    marginTop: SPACING.md,
    height: 46,
    borderRadius: BORDER_RADIUS.md,
    backgroundColor: COLORS.PrimaryDark,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: SPACING.sm,
  },
  dropText: { color: '#fff', fontWeight: '700', fontSize: TYPOGRAPHY.sizes.base },

  // ---- held ----
  heldCard: {
    backgroundColor: COLORS.Surface,
    borderRadius: BORDER_RADIUS.lg,
    borderWidth: 1,
    borderColor: COLORS.Warning,
    padding: SPACING.md,
    marginBottom: SPACING.sm,
  },
  heldBadgeText: {
    fontSize: 11,
    fontWeight: '700',
    color: COLORS.Warning,
    letterSpacing: 0.5,
  },
  heldTimer: { fontSize: 12, fontWeight: '600', color: COLORS.TextSecondary },
  startHeldButton: {
    marginTop: SPACING.md,
    height: 44,
    borderRadius: BORDER_RADIUS.md,
    backgroundColor: COLORS.Primary,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  startHeldText: { color: '#fff', fontWeight: '700' },

  // ---- offer weight / overload ----
  offerHeadline: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
  },
  offerWeight: {
    fontSize: TYPOGRAPHY.sizes.lg,
    fontWeight: TYPOGRAPHY.weights.bold,
    color: COLORS.TextSecondary,
    fontVariant: ['tabular-nums'],
  },

  // ---- hold / accept variants ----
  holdButton: {
    flex: 1.4,
    height: 46,
    borderRadius: BORDER_RADIUS.md,
    borderWidth: 1,
    borderColor: COLORS.Primary,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  holdText: { color: COLORS.Primary, fontWeight: '700', fontSize: TYPOGRAPHY.sizes.sm },
  // ---- door acceptance ----
  //
  // Pulled up under the offer card it belongs to (the offer card carries a
  // bottom margin of its own), so the two read as one unit.
  acceptCard: {
    backgroundColor: COLORS.Surface,
    borderRadius: BORDER_RADIUS.lg,
    borderWidth: 1,
    borderColor: COLORS.Border,
    padding: SPACING.md,
    marginTop: -SPACING.xs,
    marginBottom: SPACING.md,
    ...SHADOWS.light,
  },
  acceptHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.xs,
    marginBottom: SPACING.sm,
  },
  acceptTitle: {
    fontSize: TYPOGRAPHY.sizes.sm,
    fontWeight: TYPOGRAPHY.weights.semibold,
    color: COLORS.TextPrimary,
    letterSpacing: 0.3,
  },
  acceptOption: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: SPACING.sm,
    borderWidth: 1,
    borderColor: COLORS.Border,
    borderRadius: BORDER_RADIUS.md,
    padding: SPACING.sm,
    marginBottom: SPACING.sm,
  },
  acceptOptionSelected: {
    borderColor: COLORS.Primary,
    backgroundColor: COLORS.Background,
  },
  acceptOptionBody: { flex: 1 },
  acceptOptionLabel: {
    fontSize: TYPOGRAPHY.sizes.sm,
    fontWeight: TYPOGRAPHY.weights.semibold,
    color: COLORS.TextPrimary,
  },
  acceptOptionLabelSelected: { color: COLORS.PrimaryDark },
  acceptOptionHint: {
    fontSize: TYPOGRAPHY.sizes.xs,
    color: COLORS.TextSecondary,
    marginTop: 2,
  },
  acceptConfirm: {
    backgroundColor: COLORS.Primary,
    borderRadius: BORDER_RADIUS.md,
    paddingVertical: SPACING.sm + 2,
    alignItems: 'center',
  },
  acceptConfirmDisabled: { opacity: 0.45 },
  acceptConfirmText: {
    color: COLORS.Surface,
    fontSize: TYPOGRAPHY.sizes.sm,
    fontWeight: TYPOGRAPHY.weights.semibold,
  },

  // ---- waiting on a business ----
  awaitCard: {
    backgroundColor: COLORS.Background,
    borderRadius: BORDER_RADIUS.lg,
    borderWidth: 1,
    borderColor: COLORS.Warning,
    padding: SPACING.md,
    marginBottom: SPACING.md,
  },
  awaitTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
    marginBottom: SPACING.xs,
  },
  awaitTitle: {
    fontSize: TYPOGRAPHY.sizes.base,
    fontWeight: TYPOGRAPHY.weights.semibold,
    color: COLORS.TextPrimary,
  },
  awaitBody: {
    fontSize: TYPOGRAPHY.sizes.sm,
    color: COLORS.TextSecondary,
    lineHeight: 20,
  },

  offerCard: {
    backgroundColor: COLORS.Surface,
    borderRadius: BORDER_RADIUS.lg,
    borderWidth: 1,
    borderColor: COLORS.Accent,
    padding: SPACING.md,
    marginBottom: SPACING.sm,
    ...SHADOWS.light,
  },
  offerCardExpired: { opacity: 0.55, borderColor: COLORS.Border },
  offerTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: SPACING.sm,
  },
  offerBadge: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  offerBadgeText: {
    fontSize: 11,
    fontWeight: '700',
    color: COLORS.Primary,
    letterSpacing: 0.5,
  },
  countdown: {
    backgroundColor: '#E8F5E9',
    borderRadius: BORDER_RADIUS.full,
    paddingHorizontal: SPACING.sm,
    paddingVertical: 3,
  },
  countdownExpired: { backgroundColor: '#F3F4F6' },
  countdownText: { fontSize: 12, fontWeight: '700', color: COLORS.PrimaryDark },
  countdownTextExpired: { color: COLORS.TextSecondary },

  offerDistance: {
    fontSize: TYPOGRAPHY.sizes.xl,
    fontWeight: TYPOGRAPHY.weights.bold,
    color: COLORS.TextPrimary,
  },
  /* The hotel or the customer, reading as the card's subject. Weighted
     above the address below it, which keeps its own size and colour. */
  offerName: {
    fontSize: TYPOGRAPHY.sizes.base,
    fontWeight: TYPOGRAPHY.weights.semibold,
    color: COLORS.TextPrimary,
    marginTop: 2,
  },
  offerAddress: {
    fontSize: TYPOGRAPHY.sizes.sm,
    color: COLORS.TextSecondary,
    marginTop: 2,
    lineHeight: 19,
  },
  offerMeta: {
    fontSize: TYPOGRAPHY.sizes.xs,
    color: COLORS.TextSecondary,
    marginTop: SPACING.xs,
  },
  // What one batch of a partly-dispatched order carries.
  batchBox: {
    marginTop: SPACING.xs,
    paddingVertical: SPACING.xs,
    paddingHorizontal: SPACING.sm,
    borderRadius: 8,
    backgroundColor: '#EEF6FF',
  },
  batchTitle: {
    fontSize: TYPOGRAPHY.sizes.xs,
    fontWeight: '800',
    color: COLORS.Primary,
    letterSpacing: 0.3,
  },
  batchRow: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 2 },
  batchItem: { flex: 1, fontSize: TYPOGRAPHY.sizes.xs, color: COLORS.TextPrimary },
  batchQty: { fontSize: TYPOGRAPHY.sizes.xs, fontWeight: '700', color: COLORS.TextPrimary },
  batchTotal: { fontSize: TYPOGRAPHY.sizes.xs, color: COLORS.TextSecondary, marginTop: 4 },
  offerActions: {
    flexDirection: 'row',
    gap: SPACING.sm,
    marginTop: SPACING.md,
  },
  declineButton: {
    flex: 1,
    height: 46,
    borderRadius: BORDER_RADIUS.md,
    borderWidth: 1,
    borderColor: COLORS.Border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  declineText: { color: COLORS.TextSecondary, fontWeight: '600' },
  acceptButton: {
    flex: 1.4,
    height: 46,
    borderRadius: BORDER_RADIUS.md,
    backgroundColor: COLORS.Primary,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  acceptText: { color: '#fff', fontWeight: '700', fontSize: TYPOGRAPHY.sizes.base },
  buttonDisabled: { opacity: 0.5 },

  jobCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
    backgroundColor: COLORS.Surface,
    borderRadius: BORDER_RADIUS.md,
    borderWidth: 1,
    borderColor: COLORS.Border,
    padding: SPACING.md,
    marginBottom: SPACING.sm,
  },
  jobIcon: {
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: '#E8F5E9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  jobTitle: {
    fontSize: TYPOGRAPHY.sizes.base,
    fontWeight: TYPOGRAPHY.weights.semibold,
    color: COLORS.TextPrimary,
  },
  /* The address, under the name that now leads the card. Same size and
     colour as the meta line, so the title keeps its weight alone. */
  jobAddress: { fontSize: TYPOGRAPHY.sizes.sm, color: COLORS.TextSecondary, marginTop: 2 },
  jobMeta: { fontSize: TYPOGRAPHY.sizes.xs, color: COLORS.TextSecondary, marginTop: 2 },
  jobNavButton: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: COLORS.Primary,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: SPACING.xs,
  },

  empty: {
    alignItems: 'center',
    gap: SPACING.sm,
    backgroundColor: COLORS.Surface,
    borderRadius: BORDER_RADIUS.md,
    borderWidth: 1,
    borderColor: COLORS.Border,
    borderStyle: 'dashed',
    padding: SPACING.lg,
  },
  emptyText: {
    fontSize: TYPOGRAPHY.sizes.sm,
    color: COLORS.TextSecondary,
    textAlign: 'center',
    lineHeight: 19,
  },

  statRow: { flexDirection: 'row', gap: SPACING.sm },
  statTile: {
    flex: 1,
    backgroundColor: COLORS.Surface,
    borderRadius: BORDER_RADIUS.md,
    borderWidth: 1,
    borderColor: COLORS.Border,
    padding: SPACING.md,
    alignItems: 'center',
  },
  statValue: {
    fontSize: TYPOGRAPHY.sizes.xxl,
    fontWeight: TYPOGRAPHY.weights.bold,
    color: COLORS.Primary,
  },
  statLabel: { fontSize: TYPOGRAPHY.sizes.xs, color: COLORS.TextSecondary, marginTop: 2 },
});
