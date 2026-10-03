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
};

export default chatApi;
