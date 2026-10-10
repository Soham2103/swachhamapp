import apiClient from './api';
import { ApiResponse } from '../types';

/**
 * Rider API.
 *
 * Same axios client as every other module, so the bearer token, base URL and
 * error shaping are the ones the app already has.
 *
 * NOTHING HERE CARRIES A PRICE. The rider endpoints do not return unit
 * prices, line amounts or order totals — a rider carries bags, and what the
 * bags are worth is not their question. The types below are the whole of what
 * a rider session can learn about an order.
 */

export type VehicleType = 'BIKE' | 'SCOOTER' | 'CYCLE' | 'VAN' | 'OTHER';

export type JobType = 'PICKUP' | 'DELIVERY';

export type JobStatus =
  | 'PENDING'
  | 'OFFERED'
  | 'ASSIGNED'
  | 'EN_ROUTE'
  | 'ARRIVED'
  | 'COLLECTED'
  | 'HELD'
  | 'COMPLETED'
  | 'CANCELLED'
  | 'UNASSIGNED';

export interface RiderProfile {
  user_id: string;
  name: string | null;
  mobile_number: string | null;
  vehicle_type: VehicleType;
  vehicle_number: string | null;
  license_number: string | null;
  is_online: boolean;
  last_latitude: number | null;
  last_longitude: number | null;
  last_location_at: string | null;
  active_job_count: number;
  max_active_jobs: number;
  completed_jobs: number;
  cancelled_jobs: number;
}

/** One item line of a pending-item batch: what was dispatched in that batch. */
export interface BatchItem {
  order_item_id: string;
  item_name: string;
  quantity: number;
}

/** A job waiting for this rider to accept or decline, with its countdown. */
export interface JobOffer {
  offer_id: string;
  job_id: string;
  order_id: string;
  order_number: string;
  job_type: JobType;
  address_text: string | null;
  contact_name: string | null;
  latitude: number | null;
  longitude: number | null;
  /** Where a DELIVERY is collected from — the facility. Null for a pickup. */
  origin_address: string | null;
  origin_latitude: number | null;
  origin_longitude: number | null;
  distance_m: number;
  distance_label: string;
  /**
   * Whether a business account stands behind this order.
   *
   * The door acceptance card is shown only when it does: the uncounted path
   * raises a ticket for that account, and a plain customer pickup has nobody
   * to raise it with.
   */
  has_business: boolean;
  item_count: number;
  /** The whole order's pieces. Optional: older servers do not send it. */
  total_quantity?: number;
  /**
   * PENDING-ITEM BATCHES. When the Sorter sends an order in batches, each
   * batch is its own dispatch under the same order number. `is_batch` is true
   * for such a dispatch, and `batch_quantity` / `batch_item_count` are the
   * pieces and lines in THIS batch only (null otherwise). `total_quantity`
   * stays the whole order's. Optional: older servers do not send them.
   */
  dispatch_round?: number;
  is_batch?: boolean;
  batch_quantity?: number | null;
  batch_item_count?: number | null;
  /** The items and quantities dispatched in THIS batch. Empty unless `is_batch`. */
  batch_items?: BatchItem[];
  /**
   * The order's weight, shown as INFORMATION only.
   *
   * Nothing is computed from it and nothing is refused because of it. It is
   * on the card because it is how a rider decides whether to take a second
   * pickup now or hold it — the judgement is theirs, not the server's.
   */
  weight_kg: number;
  /**
   * WHEN THE ORDER IS DUE, both legs — the same four fields a job carries, so
   * one component renders the schedule on an offer and on a job alike. See
   * `RiderJob` below for what each means and when each is null.
   */
  assigned_pickup_date: string | null;
  assigned_pickup_time: string | null;
  delivery_date: string | null;
  delivery_time_start: string | null;
  delivery_time_end: string | null;
  offered_at: string;
  /**
   * Seconds until the request's time slot ends, as the SERVER counted them,
   * or null when it has no slot. The request can be accepted until then.
   * Undefined from an older server, which only sends `expires_in_seconds`.
   */
  slot_ends_in_seconds?: number | null;
  /**
   * Seconds left on the offer, as the SERVER counted them.
   *
   * Not a timestamp: an `expires_at` would have to survive MySQL's timezone
   * on the way out and the phone's clock on the way in, and a phone with a
   * wrong clock would show a wrong countdown. A duration is immune to both.
   */
  expires_in_seconds: number;
}

export interface RiderJob {
  job_id: string;
  order_id: string;
  order_number: string;
  job_type: JobType;
  status: JobStatus;
  address_text: string | null;
  latitude: number | null;
  longitude: number | null;
  /**
   * Where a DELIVERY is collected from — the facility. Null for a pickup.
   *
   * A delivery therefore has two stops, and which one the rider is heading
   * for depends on whether they have loaded yet.
   */
  origin_address: string | null;
  origin_latitude: number | null;
  origin_longitude: number | null;
  contact_name: string | null;
  /** Only present while the rider is carrying the job. */
  contact_mobile: string | null;
  handover_code_required: boolean;
  /**
   * THE ACCEPTANCE STEP, inside the order.
   *
   * `acceptance_required` is the only field the screen has to branch on: true
   * means show the section and block every onward action until it is done.
   * It is true only for a business order that has not been accepted yet — a
   * customer pickup has no counting step and never sees one.
   *
   * The server enforces the same rule, so these fields decide what the rider
   * is SHOWN, never whether the rule holds.
   */
  has_business: boolean;
  acceptance_required: boolean;
  door_acceptance_mode: DoorAcceptanceMode | null;
  /** Total pieces counted. Only ever set when the mode is WITH_COUNT. */
  accepted_piece_count: number | null;
  door_accepted_at: string | null;
  /**
   * The scheduled pickup, as the Manager assigned it. DISPLAY ONLY — there is
   * no rider call that writes either field. Null until one is scheduled.
   */
  /** YYYY-MM-DD, business time. */
  assigned_pickup_date: string | null;
  /** HH:MM:SS, business time. */
  assigned_pickup_time: string | null;
  /**
   * The booked DELIVERY, from the `deliveries` row. DISPLAY ONLY, like the
   * pickup above.
   *
   * All three are null until a delivery has actually been booked, which is the
   * usual state of a fresh order — the delivery is arranged after the laundry
   * has been seen. The card says "not scheduled" rather than guessing a
   * window.
   *
   * A delivery is a two-hour SLOT, not a moment like the assigned pickup, so
   * it carries both ends of its window.
   */
  /** YYYY-MM-DD, business time. */
  delivery_date: string | null;
  /** HH:MM:SS, business time. */
  delivery_time_start: string | null;
  /** HH:MM:SS, business time. */
  delivery_time_end: string | null;
  weight_kg: number;
  item_count: number;
  total_quantity: number;
  /**
   * PENDING-ITEM BATCHES. When the Sorter sends an order in batches, each
   * batch is its own dispatch under the same order number. `is_batch` is true
   * for such a dispatch, and `batch_quantity` / `batch_item_count` are the
   * pieces and lines in THIS batch only (null otherwise). `total_quantity`
   * stays the whole order's. Optional: older servers do not send them.
   */
  dispatch_round?: number;
  is_batch?: boolean;
  batch_quantity?: number | null;
  batch_item_count?: number | null;
  /** The items and quantities dispatched in THIS batch. Empty unless `is_batch`. */
  batch_items?: BatchItem[];
  assigned_at: string | null;
  en_route_at: string | null;
  arrived_at: string | null;
  /** When the handover happened. The load is on the bike from here. */
  collected_at: string | null;
  /** When it came off the bike — for a pickup, at the facility. */
  completed_at: string | null;
  rider_notes: string | null;
}

/** Job detail adds the piece list. Quantities only — never an amount. */
export interface RiderJobDetail extends RiderJob {
  items: Array<{ order_item_id: string; item_name: string; quantity: number }>;
  /** The uncounted ticket, when the rider chose Without Counting. */
  door_ticket: DoorTicket | null;
  /** The live item-by-item checking sheet. Empty until it is submitted. */
  item_checks: DoorItemCheck[];
  /**
   * Why the handover must wait — the business has not answered, or rejected a
   * line that needs rechecking. Null when the rider may continue. The server
   * refuses the handover for the same reason, so this only explains it.
   */
  handover_block_reason: string | null;
}

/** The rider's reason for a line that did not match. Exactly these three. */
export type DoorCheckRemark = 'DAMAGED_ITEM' | 'QUANTITY_MISMATCHED' | 'OTHER';

export const DOOR_CHECK_REMARKS: Array<{ value: DoorCheckRemark; label: string }> = [
  { value: 'DAMAGED_ITEM', label: 'Damaged Item' },
  { value: 'QUANTITY_MISMATCHED', label: 'Quantity Mismatched' },
  { value: 'OTHER', label: 'Other' },
];

export type DoorTicketStatus = 'PENDING' | 'ACCEPTED' | 'REJECTED';

/** One line of the door checking sheet. `ticket_status` null = matched. */
export interface DoorItemCheck {
  check_id: string;
  order_id: string;
  order_number: string | null;
  order_item_id: string;
  job_id: string;
  item_name: string;
  ordered_quantity: number;
  checked_quantity: number;
  difference: number;
  remark: DoorCheckRemark | null;
  remark_label: string | null;
  /** The rider's own words. Only set when the remark is OTHER. */
  remark_note?: string | null;
  ticket_status: DoorTicketStatus | null;
  quantity_before: number | null;
  created_at: string;
  resolved_at: string | null;
  superseded: boolean;
}

/** One line as the rider submits it. */
export interface CheckedItemInput {
  order_item_id: string;
  checked_quantity: number;
  remark: DoorCheckRemark | null;
  /** Required when the remark is OTHER; ignored otherwise. */
  remark_note: string | null;
}

export interface ItemCheckResult {
  job: RiderJob | null;
  messaged: boolean;
  piece_count: number;
  checks: DoorItemCheck[];
  pending_tickets: number;
  recheck: boolean;
  already_submitted: boolean;
}

export interface RiderSummary {
  profile: RiderProfile;
  today: { pickups: number; deliveries: number; completed: number };
  active_jobs: number;
  open_offers: number;
  held_jobs: number;
  /** Collected pickups still to be dropped at the facility. */
  carrying_jobs: number;
  lifetime: { completed: number; cancelled: number };
}

/** How the rider accepted at the door. */
export type DoorAcceptanceMode = 'WITH_COUNT' | 'WITHOUT_COUNT';

/**
 * The ticket raised when a load was taken WITHOUT being counted.
 *
 * PENDING until the business answers it. The rider does not proceed while it
 * is pending, which is the whole point of it existing. REJECTED sends the
 * rider back to count the load instead.
 */
export interface DoorTicket {
  ticket_id: string;
  order_id: string;
  order_number: string | null;
  job_id: string;
  status: 'PENDING' | 'ACCEPTED' | 'REJECTED';
  created_at: string;
  accepted_at: string | null;
  rejected_at?: string | null;
}

/** A job parked until the rider has room, with its reclaim countdown. */
export interface HeldJob extends RiderJob {
  held_minutes: number;
  reclaim_in_minutes: number;
}

const riderApi = {
  // ---- profile and duty ----

  getProfile: async (): Promise<ApiResponse<RiderProfile>> => {
    const response = await apiClient.get('/api/rider/me');
    return response.data;
  },

  updateProfile: async (input: {
    vehicle_type?: VehicleType;
    vehicle_number?: string;
    license_number?: string;
  }): Promise<ApiResponse<RiderProfile>> => {
    const response = await apiClient.put('/api/rider/me', input);
    return response.data;
  },

  /**
   * Go on or off duty.
   *
   * Going online REQUIRES a position: the server refuses with 428 otherwise,
   * because a rider with no coordinates is invisible to dispatch and would
   * sit waiting for offers that can never reach them.
   */
  setDuty: async (
    online: boolean,
    location?: { latitude: number; longitude: number; accuracy?: number }
  ): Promise<ApiResponse<RiderProfile>> => {
    const response = await apiClient.post('/api/rider/duty', { online, ...(location || {}) });
    return response.data;
  },

  pingLocation: async (
    latitude: number,
    longitude: number,
    accuracy?: number
  ): Promise<ApiResponse<{ updated: boolean; broadcastTo: number }>> => {
    const response = await apiClient.post('/api/rider/location', {
      latitude,
      longitude,
      accuracy,
    });
    return response.data;
  },

  // ---- offers ----

  getOffers: async (): Promise<ApiResponse<JobOffer[]>> => {
    const response = await apiClient.get('/api/rider/offers');
    return response.data;
  },

  /**
   * Take the job.
   *
   * A 409 here is normal, not an error to apologise for: another rider got
   * there first. The screen should say so plainly and drop the card.
   */
  acceptOffer: async (jobId: string): Promise<ApiResponse<RiderJob>> => {
    const response = await apiClient.post(`/api/rider/offers/${jobId}/accept`);
    return response.data;
  },

  /**
   * "With Counting & Checked."
   *
   * The same acceptance as `acceptOffer`, and additionally tells the business
   * the order was checked at the door. `messaged` is false when the order has
   * no business behind it or the message could not be written — the job is
   * accepted either way, so this is information, not a failure.
   */
  acceptOfferWithCounting: async (
    jobId: string,
    pieceCount: number
  ): Promise<ApiResponse<{ job: RiderJob; messaged: boolean; piece_count: number }>> => {
    const response = await apiClient.post(`/api/rider/offers/${jobId}/accept-with-counting`, {
      pieceCount,
    });
    return response.data;
  },

  /**
   * "Without Counting & Checked."
   *
   * Claims the job AND raises a ticket the business must accept before the
   * rider proceeds. The job is claimed straight away on purpose — an offer
   * lives 90 seconds and is raced by every nearby rider, so waiting for the
   * business first would lose it. The rider is still gated: the dashboard
   * holds them in a waiting state until `getDoorTicket` reports ACCEPTED.
   */
  acceptOfferWithoutCounting: async (
    jobId: string
  ): Promise<ApiResponse<{ job: RiderJob; ticket: DoorTicket }>> => {
    const response = await apiClient.post(`/api/rider/offers/${jobId}/accept-without-counting`);
    return response.data;
  },

  /**
   * "With Counting & Checked" — the item-by-item checking sheet.
   *
   * Every line of the order, with the quantity the rider checked. A line that
   * differs from the order carries a remark and becomes a ticket the business
   * accepts or rejects. Sent again after a rejection, it rechecks the rejected
   * lines; a duplicate send writes nothing and returns the sheet as it stands.
   */
  submitItemCheck: async (
    jobId: string,
    items: CheckedItemInput[]
  ): Promise<ApiResponse<ItemCheckResult>> => {
    const response = await apiClient.post(`/api/rider/offers/${jobId}/accept-with-counting`, {
      items,
    });
    return response.data;
  },

  /** Polled while waiting on a business. */
  getDoorTicket: async (ticketId: string): Promise<ApiResponse<DoorTicket>> => {
    const response = await apiClient.get(`/api/rider/door-tickets/${ticketId}`);
    return response.data;
  },

  /** Read on dashboard load, so a wait survives the app being closed. */
  getPendingDoorTickets: async (): Promise<ApiResponse<DoorTicket[]>> => {
    const response = await apiClient.get('/api/rider/door-tickets');
    return response.data;
  },

  /**
   * "I want it, but I am full."
   *
   * Reserves the job for this rider rather than passing it on, so a loaded
   * rider does not have to give up a pickup on their doorstep to someone
   * twice as far away. Reclaimed automatically if held too long.
   */
  holdOffer: async (jobId: string): Promise<ApiResponse<RiderJob>> => {
    const response = await apiClient.post(`/api/rider/offers/${jobId}/hold`);
    return response.data;
  },

  declineOffer: async (jobId: string): Promise<ApiResponse<null>> => {
    const response = await apiClient.post(`/api/rider/offers/${jobId}/decline`);
    return response.data;
  },

  // ---- held queue ----

  getHeldJobs: async (): Promise<ApiResponse<HeldJob[]>> => {
    const response = await apiClient.get('/api/rider/held');
    return response.data;
  },

  startHeldJob: async (jobId: string): Promise<ApiResponse<RiderJobDetail>> => {
    const response = await apiClient.post(`/api/rider/held/${jobId}/start`);
    return response.data;
  },

  releaseHeldJob: async (jobId: string): Promise<ApiResponse<null>> => {
    const response = await apiClient.post(`/api/rider/held/${jobId}/release`);
    return response.data;
  },

  /**
   * The bags reach the facility and come off the bike.
   *
   * This is what ENDS a pickup — the handover only put it on the bike. With
   * no ids everything the rider is carrying is dropped, which is the usual
   * case: a rider empties the bike in one go.
   */
  dropAtFacility: async (
    jobIds?: string[]
  ): Promise<ApiResponse<{ dropped: number; still_carrying: number }>> => {
    const response = await apiClient.post('/api/rider/drop-off', { job_ids: jobIds });
    return response.data;
  },

  // ---- jobs ----

  getJobs: async (scope: 'active' | 'completed' = 'active'): Promise<ApiResponse<RiderJob[]>> => {
    const response = await apiClient.get('/api/rider/jobs', { params: { scope } });
    return response.data;
  },

  getJob: async (jobId: string): Promise<ApiResponse<RiderJobDetail>> => {
    const response = await apiClient.get(`/api/rider/jobs/${jobId}`);
    return response.data;
  },

  /** ASSIGNED -> EN_ROUTE -> ARRIVED. Completing needs the handover code. */
  setJobStatus: async (
    jobId: string,
    status: 'EN_ROUTE' | 'ARRIVED'
  ): Promise<ApiResponse<RiderJobDetail>> => {
    const response = await apiClient.patch(`/api/rider/jobs/${jobId}/status`, { status });
    return response.data;
  },

  /** The code the customer or establishment reads out closes the job. */
  completeJob: async (
    jobId: string,
    handoverCode: string,
    notes?: string
  ): Promise<ApiResponse<RiderJobDetail>> => {
    const response = await apiClient.post(`/api/rider/jobs/${jobId}/complete`, {
      handover_code: handoverCode,
      notes,
    });
    return response.data;
  },

  releaseJob: async (jobId: string, reason?: string): Promise<ApiResponse<null>> => {
    const response = await apiClient.post(`/api/rider/jobs/${jobId}/release`, { reason });
    return response.data;
  },

  // ---- dashboard ----

  getSummary: async (): Promise<ApiResponse<RiderSummary>> => {
    const response = await apiClient.get('/api/rider/summary');
    return response.data;
  },
};

export default riderApi;
