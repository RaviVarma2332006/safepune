/**
 * SafePune — API Type Definitions
 * ==================================
 * FILE: apps/web/types/api.types.ts
 *
 * TypeScript interfaces for every shape that crosses the wire between
 * the Next.js frontend and the SafePune Express API. Kept in one file
 * so there is a single place to update when the API contract changes,
 * and so components never need to import from multiple type files for
 * a single feature.
 *
 * CONVENTIONS:
 *   - All interfaces use camelCase (the API returns snake_case JSON
 *     which Axios interceptors or the model layer convert on the way in).
 *   - Every response is wrapped in ApiResponse<T> — the standard envelope.
 *   - Raw snake_case shapes (from the API before conversion) are suffixed
 *     with `Raw` and kept at the bottom of each section for reference.
 *   - Enums mirror the PostgreSQL ENUM types from the migrations.
 *
 * SECTIONS:
 *   1.  Response envelope
 *   2.  Auth
 *   3.  User & profile
 *   4.  Safety scores
 *   5.  Locations
 *   6.  Crime & incidents
 *   7.  Maps & emergency services
 *   8.  Routes
 *   9.  SOS
 *  10.  Reports
 *  11.  Admin
 *  12.  Pagination helpers
 */

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 1 — RESPONSE ENVELOPE
// Every SafePune API endpoint returns one of these two shapes.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Standard success envelope.
 * `data` contains the typed payload for this endpoint.
 */
export interface ApiSuccessResponse<T = unknown> {
  success: true;
  data:    T;
}

/**
 * Standard error envelope.
 * `error.code` is machine-readable; `error.message` is human-readable.
 * `error.fields` is only present on 422 validation errors.
 */
export interface ApiErrorResponse {
  success: false;
  error: {
    code:           string;
    message:        string;
    fields?:        Record<string, string>;
    correlationId?: string;
  };
}

/**
 * Union of success and error envelopes.
 * Use this as the generic type on Axios calls:
 *   axios.get<ApiResponse<UserProfile>>('/users/me')
 */
export type ApiResponse<T = unknown> = ApiSuccessResponse<T> | ApiErrorResponse;

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 2 — AUTH
// ─────────────────────────────────────────────────────────────────────────────

/**
 * POST /api/v1/auth/request-otp — `data` exactly as auth.controller.ts sends it.
 * api-client does no key conversion, so this is snake_case (unlike RequestOtpResponse).
 */
export interface RequestOtpWireResponse {
  message:     string;
  /** Seconds until the OTP expires */
  expires_in:  number;
  /** Seconds before another OTP may be requested */
  retry_after: number;
}

/** POST /api/v1/auth/request-otp — response */
export interface RequestOtpResponse {
  message:     string;
  /** Seconds until the OTP expires (300 = 5 minutes) */
  expiresIn:   number;
  /** Advisory cooldown before the client can request another OTP (60s) */
  retryAfter:  number;
}

/** POST /api/v1/auth/verify-otp — response */
export interface VerifyOtpResponse {
  accessToken:  string;
  refreshToken: string;
  /** OAuth2 standard — always "Bearer" */
  tokenType:    string;
  /** Seconds until the access token expires */
  expiresIn:    number;
  /** True if this OTP verification created a new account */
  isNewUser:    boolean;
  user:         UserProfile;
}

/** POST /api/v1/auth/refresh — response */
export interface RefreshTokenResponse {
  accessToken:  string;
  refreshToken: string;
  tokenType:    string;
  expiresIn:    number;
}

/** POST /api/v1/auth/google — request body */
export interface GoogleAuthRequest {
  /** Raw Google ID token from the Google Identity Services SDK */
  idToken: string;
}

/** POST /api/v1/auth/google — response (same shape as verify-otp) */
export type GoogleAuthResponse = VerifyOtpResponse;

/** POST /api/v1/auth/logout — response */
export interface LogoutResponse {
  message: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 3 — USER & PROFILE
// ─────────────────────────────────────────────────────────────────────────────

/** RBAC roles — mirrors the user_role PostgreSQL ENUM */
export type UserRole =
  | 'user'
  | 'verifier'
  | 'ngo_partner'
  | 'city_admin'
  | 'moderator'
  | 'super_admin';

/** UI language preference — mirrors the preferred_language PostgreSQL ENUM */
export type PreferredLanguage = 'en' | 'mr' | 'hi';

/** Emergency contact relationship — mirrors the contact_relationship ENUM */
export type ContactRelationship =
  | 'mother'
  | 'father'
  | 'sister'
  | 'brother'
  | 'friend'
  | 'colleague'
  | 'spouse'
  | 'other';

/**
 * The authenticated user's public profile.
 * Returned by GET /api/v1/users/me and embedded in auth responses.
 */
export interface UserProfile {
  id:                string;
  phone:             string;
  fullName:          string;
  role:              UserRole;
  preferredLanguage: PreferredLanguage;
  isVerified:        boolean;
  profilePhotoUrl:   string | null;
  createdAt:         string; // ISO 8601
  lastActiveAt:      string | null;
}

/** PATCH /api/v1/users/me — request body */
export interface UpdateProfileRequest {
  fullName?:          string;
  preferredLanguage?: PreferredLanguage;
  profilePhotoUrl?:   string | null;
}

/** One emergency contact as returned by the API */
export interface EmergencyContact {
  id:                   string;
  contactName:          string;
  contactPhone:         string;
  relationship:         ContactRelationship | null;
  notifyOnSos:          boolean;
  notifyOnCheckinMiss:  boolean;
  contactUserId:        string | null;
  priorityOrder:        number;
  createdAt:            string;
}

/** POST /api/v1/users/me/contacts — request body */
export interface CreateContactRequest {
  contactName:          string;
  contactPhone:         string;
  relationship?:        ContactRelationship;
  notifyOnSos?:         boolean;
  notifyOnCheckinMiss?: boolean;
  priorityOrder?:       number;
}

/** PATCH /api/v1/users/me/contacts/:id — request body */
export type UpdateContactRequest = Partial<CreateContactRequest>;

/** GET /api/v1/users/me/contacts — response */
export interface ContactsResponse {
  contacts: EmergencyContact[];
  total:    number;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 4 — SAFETY SCORES
// ─────────────────────────────────────────────────────────────────────────────

/** Per-factor detail returned with a full score result */
export interface ScoreFactor {
  /** Normalised value 0–100 after the scoring pipeline processes raw data */
  normalisedValue: number;
  /** Weight applied to this factor (day or night, based on current hour) */
  weight:          number;
  /** normalisedValue × weight — contribution to the final score */
  contribution:    number;
}

/**
 * Full safety score result for a single location.
 * Returned by GET /api/v1/scores?location_id=:id
 */
export interface SafetyScore {
  locationId:      string;
  name:            string;
  wardName:        string | null;
  lat:             number;
  lng:             number;
  /** Final 0–100 score after time multiplier */
  score:           number;
  /** Score before the time-of-day multiplier is applied */
  rawScore:        number;
  /** 'Very Safe' | 'Safe' | 'Moderate Risk' | 'High Risk' */
  category:        string;
  /** Hex colour string matching the category */
  color:           string;
  /** Plain-English safety advice for this score and time */
  advice:          string;
  /** Current time window label: 'Morning' | 'Afternoon' | 'Evening' | 'Night' */
  timeWindow:      string;
  isNight:         boolean;
  /** Time multiplier applied (< 1.0 reduces score at night) */
  timeMultiplier:  number;
  factors:         Record<string, ScoreFactor>;
  /** ISO 8601 — when this cache entry expires and will be recomputed */
  validUntil:      string;
}

/**
 * Lightweight score marker — used in viewport batch requests where full
 * factor breakdown is unnecessary.
 * Returned by GET /api/v1/maps/score (batch endpoint).
 */
export interface ScoreMarkerResult {
  locationId: string;
  name:       string;
  wardName:   string | null;
  lat:        number;
  lng:        number;
  score:      number;
  category:   string;
  color:      string;
}

/** GET /api/v1/maps/score — query params */
export interface ScoreBatchParams {
  north:   number;
  south:   number;
  east:    number;
  west:    number;
  /** Optional: filter by location type (ward / neighbourhood / landmark) */
  type?:   string;
  /** Max markers to return — server caps at 100 */
  limit?:  number;
}

/** GET /api/v1/maps/score — response */
export interface ScoreBatchResponse {
  results:   ScoreMarkerResult[];
  total:     number;
  /** Timestamp used by the client to decide when to refetch */
  cachedAt:  string;
}

/** A safer alternative nearby location */
export interface AlternativeLocation {
  locationId:  string;
  name:        string;
  wardName:    string | null;
  score:       number;
  category:    string;
  color:       string;
  distanceKm:  number;
}

/** GET /api/v1/maps/alternatives — response */
export interface AlternativesResponse {
  alternatives: AlternativeLocation[];
  refLat:       number;
  refLng:       number;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 5 — LOCATIONS
// ─────────────────────────────────────────────────────────────────────────────

/** Location type — mirrors the location_type PostgreSQL ENUM */
export type LocationType =
  | 'ward'
  | 'neighbourhood'
  | 'landmark'
  | 'junction'
  | 'transit_hub';

/** A named location in Pune */
export interface Location {
  id:                   string;
  name:                 string;
  nameMr:               string | null;
  nameHi:               string | null;
  locationType:         LocationType;
  wardName:             string | null;
  wardNumber:           number | null;
  lat:                  number;
  lng:                  number;
  hasStreetLighting:    boolean | null;
  lightingCoveragePct:  number | null;
  hasCctv:              boolean | null;
  publicTransportScore: number | null;
  populationDensity:    number | null;
  createdAt:            string;
  updatedAt:            string;
}

/** GET /api/v1/maps/geocode — query params */
export interface GeocodeParams {
  address: string;
}

/** GET /api/v1/maps/geocode — response */
export interface GeocodeResponse {
  results: Array<{
    placeId:  string;
    name:     string;
    address:  string;
    lat:      number;
    lng:      number;
  }>;
}

/** GET /api/v1/maps/search — response */
export interface LocationSearchResponse {
  results: Array<Location & { score: number; category: string; color: string }>;
  total:   number;
  query:   string;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 6 — CRIME & INCIDENTS
// ─────────────────────────────────────────────────────────────────────────────

/** Crime type — mirrors the crime_type PostgreSQL ENUM */
export type CrimeType =
  | 'harassment'
  | 'stalking'
  | 'assault'
  | 'molestation'
  | 'robbery'
  | 'theft'
  | 'trafficking'
  | 'murder'
  | 'domestic_violence'
  | 'other';

/** Data source — mirrors the crime_data_source PostgreSQL ENUM */
export type CrimeDataSource =
  | 'ncrb'
  | 'pune_police'
  | 'pmc'
  | 'ngo'
  | 'manual';

/**
 * A weighted heatmap point.
 * Returned by GET /api/v1/maps/heatmap
 */
export interface HeatmapPoint {
  lat:    number;
  lng:    number;
  weight: number;
}

/** GET /api/v1/maps/heatmap — query params */
export interface HeatmapParams {
  /** Crime type filter — 'all' returns aggregated data */
  type:   CrimeType | 'all';
  /** Number of days of history to include */
  days:   7 | 30 | 90;
  /** Optional bounding box to limit the data returned */
  north?: number;
  south?: number;
  east?:  number;
  west?:  number;
}

/** GET /api/v1/maps/heatmap — response */
export interface HeatmapResponse {
  points:    HeatmapPoint[];
  type:      CrimeType | 'all';
  days:      number;
  total:     number;
  cachedAt:  string;
}

/** Crime trend data point for the time-series chart */
export interface CrimeTrendPoint {
  year:       number;
  month:      number;
  caseCount:  number;
  crimeType:  CrimeType;
}

/** GET /api/v1/crime/trends — response */
export interface CrimeTrendsResponse {
  locationId:  string;
  crimeType:   CrimeType | 'all';
  trend:       CrimeTrendPoint[];
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 7 — MAPS & EMERGENCY SERVICES
// ─────────────────────────────────────────────────────────────────────────────

/** Type of emergency service */
export type EmergencyServiceType = 'police' | 'hospital';

/** A police station or hospital returned by the emergency-services endpoint */
export interface EmergencyService {
  id:               string;
  type:             EmergencyServiceType;
  name:             string;
  lat:              number;
  lng:              number;
  /** E.164 format primary phone number */
  phonePrimary:     string | null;
  phoneAlternate:   string | null;
  distanceKm:       number;
  /** Police only — dedicated women's helpdesk (1091 / Nirbhaya cell) */
  womensHelpdesk:   boolean;
  /** Police / hospital — open 24 hours */
  is24hr:           boolean;
  /** Hospital only — emergency / casualty ward available */
  hasEmergencyWard: boolean;
}

/** GET /api/v1/maps/emergency-services — query params */
export interface EmergencyServicesParams {
  lat:       number;
  lng:       number;
  /** 'police' | 'hospital' | 'all' */
  type?:     EmergencyServiceType | 'all';
  radiusKm?: number;
  limit?:    number;
}

/** GET /api/v1/maps/emergency-services — response */
export interface EmergencyServicesResponse {
  policeStations: EmergencyService[];
  hospitals:      EmergencyService[];
  refLat:         number;
  refLng:         number;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 8 — ROUTES
// ─────────────────────────────────────────────────────────────────────────────

/** Transport mode for route planning */
export type TransportMode = 'walking' | 'transit' | 'driving';

/** A waypoint on a suggested route with its local safety score */
export interface RouteWaypoint {
  lat:     number;
  lng:     number;
  score:   number;
  address: string;
}

/** A single route option returned by the route planner */
export interface RouteOption {
  id:            string;
  /** 1 = safest route */
  rank:          number;
  avgScore:      number;
  minScore:      number;
  routeCategory: string;
  routeColor:    string;
  distanceKm:    number;
  durationMins:  number;
  mode:          TransportMode;
  /** Google-encoded polyline string */
  polyline:      string;
  waypoints:     RouteWaypoint[];
  /** Human-readable route summary, e.g. "Via MG Road and FC Road" */
  summary:       string;
}

/** POST /api/v1/routes/suggest — request body */
export interface RouteSuggestRequest {
  origin:      string;
  destination: string;
  mode:        TransportMode;
}

/** POST /api/v1/routes/suggest — response */
export interface RouteSuggestResponse {
  routes:      RouteOption[];
  origin:      string;
  destination: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 9 — SOS
// ─────────────────────────────────────────────────────────────────────────────

/** SOS alert lifecycle status — mirrors the sos_status PostgreSQL ENUM */
export type SosStatus =
  | 'active'
  | 'resolving'
  | 'resolved'
  | 'cancelled';

/** How the SOS was triggered — mirrors the sos_trigger_source ENUM */
export type SosTriggerSource =
  | 'button'
  | 'shake'
  | 'voice_command'
  | 'widget'
  | 'auto_checkin_miss';

/** A contact notification record stored in sos_alerts.contacts_notified */
export interface SosContactNotification {
  contactId:    string;
  contactPhone: string;
  channel:      'sms' | 'push' | 'call';
  notifiedAt:   string; // ISO 8601
  delivered:    boolean;
}

/** A full SOS alert as returned by the API */
export interface SosAlert {
  id:                     string;
  userId:                 string;
  status:                 SosStatus;
  triggerSource:          SosTriggerSource;
  initialLat:             number;
  initialLng:             number;
  lastLat:                number;
  lastLng:                number;
  nearestPoliceStationId: string | null;
  contactsNotified:       SosContactNotification[];
  triggeredAt:            string; // ISO 8601
  resolvedAt:             string | null;
  resolvedBy:             string | null;
  cancelledReason:        string | null;
  createdAt:              string;
  updatedAt:              string;
}

/** A single location ping from the SOS trail */
export interface SosLocationPing {
  lat:            number;
  lng:            number;
  accuracyMeters: number | null;
  batteryLevel:   number | null;
  recordedAt:     string; // ISO 8601
}

/** POST /api/v1/sos — request body */
export interface TriggerSosRequest {
  triggerSource: SosTriggerSource;
  lat:           number;
  lng:           number;
}

/** POST /api/v1/sos — response */
export interface TriggerSosResponse {
  alert:      SosAlert;
  isExisting: boolean;
}

/** POST /api/v1/sos/:id/ping — request body */
export interface SosPingRequest {
  lat:             number;
  lng:             number;
  accuracyMeters?: number;
  batteryLevel?:   number;
}

/** POST /api/v1/sos/:id/ping — response */
export interface SosPingResponse {
  ping: {
    id:             string;
    sosAlertId:     string;
    lat:            number;
    lng:            number;
    accuracyMeters: number | null;
    batteryLevel:   number | null;
    recordedAt:     string;
  };
}

/** GET /api/v1/sos/:id — response */
export interface SosStatusResponse {
  alert:       SosAlert;
  recentPings: SosLocationPing[];
}

/** GET /api/v1/sos/active — response (admin only) */
export interface ActiveSosAlertsResponse {
  total:  number;
  alerts: Array<{
    id:          string;
    userId:      string;
    status:      SosStatus;
    lastLat:     number;
    lastLng:     number;
    triggeredAt: string;
    durationMs:  number;
  }>;
}

/** POST /api/v1/sos/:id/cancel — request body */
export interface CancelSosRequest {
  cancelledReason?: string;
}

/**
 * POST /api/v1/sos/:id/resolve and /cancel — `data` exactly as sos.controller.ts
 * formatAlert() sends it (snake_case; api-client does no key conversion).
 * contacts_notified is omitted until sos.repo defines its shape.
 */
export interface SosAlertWireResponse {
  alert: {
    id:                        string;
    user_id:                   string;
    status:                    SosStatus;
    trigger_source:            SosTriggerSource;
    initial_lat:               number;
    initial_lng:               number;
    last_lat:                  number;
    last_lng:                  number;
    nearest_police_station_id: string | null;
    triggered_at:              string;
    resolved_at:               string | null;
    resolved_by:               string | null;
    cancelled_reason:          string | null;
    created_at:                string;
    updated_at:                string;
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 10 — REPORTS
// ─────────────────────────────────────────────────────────────────────────────

/** Incident report status */
export type ReportStatus =
  | 'pending'
  | 'verified'
  | 'rejected'
  | 'escalated';

/** An incident report as returned by the API */
export interface IncidentReport {
  id:           string;
  userId:       string | null; // null for anonymous submissions
  locationId:   string | null;
  crimeType:    CrimeType;
  severity:     number;        // 1–5
  description:  string | null;
  isAnonymous:  boolean;
  status:       ReportStatus;
  lat:          number | null;
  lng:          number | null;
  locationText: string;
  mediaUrls:    string[];
  reportedAt:   string;
  resolvedAt:   string | null;
  resolvedBy:   string | null;
}

/** POST /api/v1/reports — request body */
export interface CreateReportRequest {
  crimeType:    CrimeType;
  severity:     number;
  locationText: string;
  lat?:         number;
  lng?:         number;
  description?: string;
  isAnonymous?: boolean;
  mediaUrls?:   string[];
}

/** POST /api/v1/reports — response */
export interface CreateReportResponse {
  report:  IncidentReport;
  message: string;
}

/** GET /api/v1/reports — response (admin / moderator) */
export interface ReportsListResponse {
  reports:    IncidentReport[];
  total:      number;
  page:       number;
  pageSize:   number;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 11 — ADMIN
// ─────────────────────────────────────────────────────────────────────────────

/** GET /api/v1/admin/overview — response */
export interface AdminOverviewResponse {
  pendingReports:   number;
  activeSosAlerts:  number;
  dailyActiveUsers: number;
  totalUsers:       number;
  recentReports:    IncidentReport[];
  activeAlerts:     ActiveSosAlertsResponse['alerts'];
  highRiskWards:    Array<{
    wardName:  string;
    avgScore:  number;
    incidents: number;
  }>;
}

/** PATCH /api/v1/admin/reports/:id — request body */
export interface ModerateReportRequest {
  status:          ReportStatus;
  moderatorNote?:  string;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 12 — PAGINATION HELPERS
// ─────────────────────────────────────────────────────────────────────────────

/** Standard pagination query parameters */
export interface PaginationParams {
  page?:     number;
  pageSize?: number;
  cursor?:   string;
}

/** Standard paginated list wrapper */
export interface PaginatedResponse<T> {
  items:      T[];
  total:      number;
  page:       number;
  pageSize:   number;
  hasMore:    boolean;
  nextCursor: string | null;
}

/**
 * Generic helper to extract the data type from an ApiSuccessResponse.
 *
 * @example
 * type ScoreData = ExtractData<ApiSuccessResponse<SafetyScore>>;
 * // → SafetyScore
 */
export type ExtractData<T> = T extends ApiSuccessResponse<infer D> ? D : never;