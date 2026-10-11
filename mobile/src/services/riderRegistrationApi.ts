import * as SecureStore from 'expo-secure-store';
import apiClient from './api';
import { API_BASE_URL } from '../constants/api';
import { ApiResponse } from '../types';
import type { CreationRequest } from './managerApi';

/**
 * RIDER REGISTRATION — one client for the Super Admin and the Manager.
 *
 * The server decides what each role may do (see riderRegistration.routes):
 * both register riders and edit their pending requests; a Manager sees only
 * the riders their own requests created; only a Super Admin edits an
 * approved rider. License photos are private and load only with the bearer
 * token (`authHeader`).
 */

export interface VehicleOption {
  id: string;
  registration_number: string;
  /** How many riders already ride it — shared vehicles are allowed. */
  riders: number;
}

export interface RiderProfileData {
  user_id: string;
  name: string | null;
  email: string | null;
  mobile_number: string | null;
  license_number: string | null;
  vehicle: { id: string; registration_number: string } | null;
  license_document_id: string | null;
  /** True for a Super Admin: the profile offers Edit. */
  can_edit: boolean;
}

/** Everything the rider registration form sends. */
export interface RiderRegistrationInput {
  name: string;
  email: string;
  mobile_number: string;
  license_number: string;
  vehicle_id: string | null;
  license_document_id: string | null;
}

export const riderRegistrationApi = {
  vehicles: async (): Promise<VehicleOption[]> => {
    const res = await apiClient.get<ApiResponse<{ vehicles: VehicleOption[] }>>('/api/rider-registration/vehicles');
    return res.data.data.vehicles;
  },

  /** Uploads a license photo (base64 JPG); returns its document id. */
  uploadPhoto: async (base64: string): Promise<string> => {
    const res = await apiClient.post<ApiResponse<{ document_id: string }>>(
      '/api/rider-registration/photo', { image_base64: base64 }, { timeout: 120000 }
    );
    return res.data.data.document_id;
  },

  /** A license photo's URL — private: pass `authHeader()` as the image headers. */
  photoUrl: (documentId: string): string => `${API_BASE_URL}/api/rider-registration/photo/${documentId}`,

  authHeader: async (): Promise<Record<string, string>> => {
    const token = await SecureStore.getItemAsync('swachham_access_token');
    return token ? { Authorization: `Bearer ${token}` } : {};
  },

  /** Edit a PENDING rider request — every registration field. */
  updateRequest: async (requestId: string, input: RiderRegistrationInput): Promise<CreationRequest> => {
    const res = await apiClient.put<ApiResponse<CreationRequest>>(`/api/rider-registration/requests/${requestId}`, input);
    return res.data.data;
  },

  getRider: async (userId: string): Promise<RiderProfileData> => {
    const res = await apiClient.get<ApiResponse<RiderProfileData>>(`/api/rider-registration/riders/${userId}`);
    return res.data.data;
  },

  /** Super Admin: an approved rider's license number, vehicle and photo. */
  saveRider: async (
    userId: string,
    input: { license_number: string; vehicle_id: string | null; license_document_id: string | null }
  ): Promise<RiderProfileData> => {
    const res = await apiClient.put<ApiResponse<RiderProfileData>>(`/api/rider-registration/riders/${userId}`, input);
    return res.data.data;
  },
};

export default riderRegistrationApi;
