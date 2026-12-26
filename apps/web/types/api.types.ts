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
 *   - All interfaces use camelCase. The API speaks snake_case; the
 *     interceptors in lib/api-client.ts convert request bodies/params
 *     (camel → snake) and the response `data` payload (snake → camel).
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

/** POST /api/v1/auth/request-otp — response */
export interface RequestOtpResponse {
  message:     string;
  /** Seconds until the OTP expires (600 = 10 minutes) */
  expiresIn:   number;
  /** Advisory cooldown before the client can request another OTP (60s) */
  retryAfter:  number;
}

/** GET /api/v1/auth/login-options — response */
export interface LoginOptionsResponse {
  phoneOtpMode: 'console' | 'demo' | 'sms';
  /** The fixed demo code; null unless phoneOtpMode is 'demo' */
  demoOtp:      string | null;
  /** E.164 numbers the demo code works for; empty unless phoneOtpMode is 'demo' */
  demoPhones:   string[];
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
  /** null for an account created by email login */
  phone:             string | null;
  /** verified email address, or null */
  email:             string | null;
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

/** Travel modes the route planner supports (GET /routes/modes). Transit is not offered. */
export type TransportMode = 'walking' | 'two_wheeler' | 'driving';

export type RouteTag = 'safest' | 'fastest' | 'balanced';

/** One scored sample along a route; `polylineIndex` points into `polyline`. */
export interface RouteSample {
  lat:           number;
  lng:           number;
  score:         number;
  color:         string;
  polylineIndex: number;
}

/** A single route option returned by POST /routes/suggest */
export interface RouteOption {
  id:              string;
  /** 1 = highest average score */
  rank:            number;
  mode:            TransportMode;
  /** true when generated by routing via an offset waypoint */
  variant:         boolean;
  tags:            RouteTag[];
  distanceM:       number;
  durationS:       number;
  avgScore:        number;
  minScore:        number;
  level:           string;
  label:           string;
  color:           string;
  summary:         string;
  /** police stations / hospitals within 300 m of the route; null when the lookup failed */
  policeNearby:    number | null;
  hospitalsNearby: number | null;
  weakest:         { lat: number; lng: number; score: number; name: string | null } | null;
  /** [lat, lng] pairs, simplified to ≤ 200 points */
  polyline:        [number, number][];
  samples:         RouteSample[];
}

/** POST /api/v1/routes/suggest — request body (origin/destination: "lat,lng" or place text) */
export interface RouteSuggestRequest {
  origin:      string;
  destination: string;
  mode:        TransportMode;
  hour?:       number;
  /** Client-chosen UUID, so GET /routes/queue/:ticket can report this request's position */
  ticket?:     string;
}

export interface RouteEndpoint {
  query:  string;
  name:   string;
  lat:    number;
  lng:    number;
  source: string;
}

/** POST /api/v1/routes/suggest — response */
export interface RouteSuggestResponse {
  origin:      RouteEndpoint;
  destination: RouteEndpoint;
  mode:        TransportMode;
  hour:        number;
  provider:    'osm' | 'google';
  routes:      RouteOption[];
  computedAt:  string;
  /** true when samples were skipped / not reached, routes dropped or nearby counts missing */
  partial:         boolean;
  samplesSkipped:  number;
  samplesUnscored: number;
  routesDropped:   number;
  queue:       { positionAtArrival: number; waitedMs: number };
  timingMs:    { resolve: number; routing: number; scoring: number; total: number; samplesScored: number };
}

/** GET /api/v1/routes/queue/:ticket — where a pending route request is */
export interface RouteQueueStatus {
  state:    'waiting' | 'planning' | 'unknown';
  /** 1 = next to start (only while waiting) */
  position?: number;
  planning: number;
  waiting:  number;
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 9 — SOS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * SOS alert lifecycle status — mirrors the sos_alert_status ENUM (migration 012).
 *   active     live; pings accepted
 *   resolving  reserved: responder acknowledged, still live (nothing sets it yet)
 *   resolved   user tapped "I'm safe" (or an admin closed it) — terminal
 *   cancelled  user cancelled a false trigger — terminal
 */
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

/** One entry of sos_alerts.contacts_notified (one SMS to one contact). */
export interface SosContactNotification {
  contactId: string;
  name:      string;
  channel:   'sms';
  /** alert = the SOS itself; resolved / cancelled = the follow-up message. */
  kind:      'alert' | 'resolved' | 'cancelled';
  status:    'sent' | 'failed';
  error?:    string | null;
  at:        string; // ISO 8601
}

export interface SosNearestPoliceStation {
  id:           string;
  name:         string;
  phonePrimary: string;
  distanceM:    number;
}

/** A full SOS alert as returned by the API (camelCase after api-client). */
export interface SosAlert {
  id:                   string;
  userId:               string;
  status:               SosStatus;
  triggerSource:        SosTriggerSource;
  initialLat:           number;
  initialLng:           number;
  lastLat:              number;
  lastLng:              number;
  lastPingAt:           string | null;
  nearestPoliceStation: SosNearestPoliceStation | null;
  contactsNotified:     SosContactNotification[];
  triggeredAt:          string; // ISO 8601
  resolvedAt:           string | null;
  resolvedBy:           string | null;
  cancelledAt:          string | null;
  cancelledReason:      string | null;
  updatedAt:            string;
}

/** A single location ping from the SOS trail (REST shape). */
export interface SosLocationPing {
  lat:          number;
  lng:          number;
  accuracyM:    number | null;
  speedMps:     number | null;
  headingDeg:   number | null;
  batteryLevel: number | null;
  recordedAt:   string; // ISO 8601
}

/** POST /api/v1/sos — request body */
export interface TriggerSosRequest {
  triggerSource: SosTriggerSource;
  lat:           number;
  lng:           number;
}

/** POST /api/v1/sos — 201 data, and the `data` of the 409 SOS_ALREADY_ACTIVE error. */
export interface TriggerSosResponse {
  alert:      SosAlert;
  isExisting: boolean;
}

/** POST /api/v1/sos/:id/ping — request body (no Pune bounds check; ranges only) */
export interface SosPingRequest {
  lat:           number;
  lng:           number;
  accuracyM?:    number | null;
  speedMps?:     number | null;
  headingDeg?:   number | null;
  batteryLevel?: number | null;
  recordedAt?:   string;
}

/** POST /api/v1/sos/:id/ping — response */
export interface SosPingResponse {
  ping: SosLocationPing;
}

/** GET /api/v1/sos/:id and GET /api/v1/sos/me/active — response */
export interface SosStatusResponse {
  alert:       SosAlert | null;
  recentPings: SosLocationPing[];
}

/** GET /api/v1/sos/active — response (admin roles only) */
export interface ActiveSosAlertsResponse {
  total:  number;
  alerts: Array<{
    id:          string;
    userId:      string;
    userName:    string;
    status:      SosStatus;
    lastLat:     number;
    lastLng:     number;
    lastPingAt:  string | null;
    triggeredAt: string;
    durationMs:  number;
  }>;
}

/** POST /api/v1/sos/:id/cancel — request body */
export interface CancelSosRequest {
  cancelledReason?: string;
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