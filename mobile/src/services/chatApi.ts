import apiClient from './api';
import { ApiResponse } from '../types';

/**
 * Swachham assistant API.
 *
 * Uses the same axios client as every other module, so the bearer token and
 * base URL are the ones the app already has. No prompt, no rules and no
 * credentials live in the app — it sends a message and renders the reply.
 */

export interface ChatReply {
  reply: string;
  /** Follow-up questions to offer as chips under the answer. */
  suggestions: string[];
}

export interface ChatWelcome {
  greeting: string;
  suggestions: string[];
}

/** Which part of the app the question was asked from. */
export type ChatSection = 'business' | 'customer' | 'general';

/* ===================================================================
 * ORDERING BY TALKING
 *
 * The two calls below build and then place an order. They are on the
 * BUSINESS ORDERING router, not the chat one, because the order they
 * produce is an ordinary business order -- the same endpoint family the
 * cart and checkout screens use, with the same authentication. The
 * business is the signed-in one; it is never sent.
 * =================================================================== */

export interface ChatDraftLine {
  item_id: string;
  item_name: string;
  quantity: number;
  /** Null while the customer still has a service to choose. */
  service_code: string | null;
  service_name: string | null;
  service_options: Array<{ code: string; name: string }>;
}

export interface ChatOrderDraft {
  laundry_type: 'hotel' | 'guest' | null;
  order_type: 'standard' | 'quick' | null;
  guest_for: 'ROOM' | 'STAFF' | null;
  guest_room_number: string | null;
  guest_staff_details: string | null;
  lines: ChatDraftLine[];
}

export type ChatOrderStep =
  | 'laundry_type' | 'items' | 'service' | 'guest_detail' | 'order_type' | 'summary';

export interface ChatOrderReply {
  draft: ChatOrderDraft;
  reply: string;
  step: ChatOrderStep;
  pending_service: ChatDraftLine[];
  notices: string[];
  /** False when the message was an ordinary question, not an order. */
  understood: boolean;
}

export interface PlacedOrder {
  id: string;
  order_number: string;
  status: string;
}

export const EMPTY_ORDER_DRAFT: ChatOrderDraft = {
  laundry_type: null,
  order_type: null,
  guest_for: null,
  guest_room_number: null,
  guest_staff_details: null,
  lines: [],
};

/* ===================================================================
 * SCAN ORDER — a photographed laundry list, read into a draft
 *
 * It lives in this file because it produces the SAME `ChatOrderDraft` the
 * assistant produces and is confirmed by the SAME `confirmOrder` below. A
 * scanned order and a typed one are one order flow with two ways in; a
 * second client module would invite a second confirm, which is exactly what
 * must not exist.
 * =================================================================== */

/** How sure the server is about one scanned line. */
export type ScanLineConfidence =
  | 'matched'
  | 'quantity_unclear'
  | 'service_unclear'
  | 'ambiguous'
  | 'unmatched';

export interface ScannedLine extends ChatDraftLine {
  /** Exactly what the reader saw, so it can be checked against the page. */
  source_text: string;
  confidence: ScanLineConfidence;
  note: string | null;
  alternatives: Array<{ item_id: string; item_name: string }>;
  /** Which photo this line came off, 1-based. */
  page: number;
}

export interface ScanOrderResult {
  draft: ChatOrderDraft;
  lines: ScannedLine[];
  recognised_text: string;
  /** How many photos were read. */
  pages: number;
  needs_review: number;
  notices: string[];
}

export const chatApi = {
  getWelcome: async (): Promise<ApiResponse<ChatWelcome>> => {
    const response = await apiClient.get<ApiResponse<ChatWelcome>>('/api/chat/welcome');
    return response.data;
  },

  send: async (message: string, section: ChatSection = 'general'): Promise<ApiResponse<ChatReply>> => {
    const response = await apiClient.post<ApiResponse<ChatReply>>('/api/chat', {
      message,
      section,
    });
    return response.data;
  },

  /**
   * One turn of the order conversation.
   *
   * The draft goes up and comes back changed; nothing is stored server side
   * between turns, so closing the chat abandons the order and leaves nothing
   * behind. No order exists until `confirmOrder` below.
   */
  orderDraft: async (
    message: string,
    draft: ChatOrderDraft | null
  ): Promise<ChatOrderReply> => {
    const response = await apiClient.post<ApiResponse<ChatOrderReply>>(
      '/api/businesses/chat-order/draft',
      { message, draft }
    );
    return response.data.data;
  },

  /**
   * Places the drafted order.
   *
   * The ONLY call in this file that creates anything. The server revalidates
   * every line and prices it itself; what is sent is the choices, never an
   * amount.
   */
  confirmOrder: async (draft: ChatOrderDraft): Promise<PlacedOrder> => {
    const response = await apiClient.post<ApiResponse<PlacedOrder>>(
      '/api/businesses/chat-order/confirm',
      { draft }
    );
    return response.data.data;
  },

  /**
   * Reads a photographed order into a draft.
   *
   * WRITES NOTHING. No order, no cart — it answers with lines to review.
   * The order is placed by `confirmOrder` above, after the business has
   * corrected whatever the reader got wrong, and by nothing else.
   *
   * The image goes up as base64 JSON, the way the Sorter's defect photo
   * already does, so no upload dependency is added for one screen.
   */
  scanOrder: async (input: {
    laundryType: 'hotel' | 'guest';
    orderType: 'standard' | 'quick';
    /** One entry per sheet. A written list often runs to several. */
    images: Array<{ imageBase64: string; mimeType: string }>;
  }): Promise<ScanOrderResult> => {
    const response = await apiClient.post<ApiResponse<ScanOrderResult>>(
      '/api/businesses/scan-order/read',
      {
        laundry_type: input.laundryType,
        order_type: input.orderType,
        images: input.images.map((image) => ({
          image_base64: image.imageBase64,
          mime_type: image.mimeType,
        })),
      },
      /*
       * OCR is slow — several seconds per photo, and the first scan after
       * a deploy also downloads the language model. The default client
       * timeout would give up before a correct answer arrived, and a
       * multi-sheet order multiplies the wait.
       */
      { timeout: 300000 }
    );
    return response.data.data;
  },
};

export default chatApi;
