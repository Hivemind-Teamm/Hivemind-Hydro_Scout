'use client';

import IncidentTrackingStatus from './IncidentTrackingStatus';

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import dynamic from 'next/dynamic';
import { doc, onSnapshot } from 'firebase/firestore';
import MapView, { type MapProvider, type MapController, type FireOverlay } from './MapView';
import DashboardOverlay from './DashboardOverlay';
import type { SearchPlaceSelection } from './MapSearchBar';
import type { SearchPin } from './SearchPinMarker';
import HydrantInfoPanel from './HydrantInfoPanel';
import FirstUseTour, { type FirstUseTourStep } from './FirstUseTour';
import FullDetailsPanel from './FullDetailsPanel';
import EditStatusPanel from './EditStatusPanel';
import DamageReportModal from './DamageReportModal';
import ReportsPanel from './ReportsPanel';
import AccountCenterModal from './AccountCenterModal';
import UserProfileModal, { type ViewingUser } from './UserProfileModal';
import LocationPreviewPanel from './LocationPreviewPanel';
import NearestHydrantPanel from './NearestHydrantPanel';
import FireResponsePanel from './FireResponsePanel';
import StationResponseControl from './StationResponseControl';
import HydrantCheckingPanel from './HydrantCheckingPanel';

// The three heaviest, rarely-open surfaces are split out of the initial
// bundle so the first load parses/executes less JS on phones. They're warmed
// right after the map is ready (see the effect below), which also lets the
// service worker cache their chunks for offline use — same pattern MapView
// uses for the MapLibre chunk.
const OperationsDashboard = dynamic(() => import('./OperationsDashboard'), { ssr: false });
const AdminDashboard      = dynamic(() => import('./AdminDashboard'),      { ssr: false });
const PinHydrantModal     = dynamic(() => import('./PinHydrantModal'),     { ssr: false });
import {
  countByStatus,
  DEFAULT_VISIBLE_STATUSES,
  STATUS_META,
  type Hydrant,
  type HydrantStatus,
} from '../data/hydrants';
import { useHydrants, useReports } from '../data/store';
import { useAuth } from '@/lib/auth-context';
import { db } from '@/lib/firebase';
import { useSharedFirePins } from '@/lib/use-shared-fire-pins';
import { useHydrantOccupancy } from '@/lib/use-hydrant-occupancy';
import { useResponseVisibility } from '@/lib/use-response-location-sharing';
import { selectAutoClaimTargets } from '@/lib/hydrant-auto-claim';
import { useHydrantAutoClaim } from '@/lib/use-hydrant-auto-claim';
import { requestHydrantOccupancy } from '@/lib/hydrant-occupancy-client';
import { recordHydrantCheck, useHydrantChecking, type HydrantCheckStatus } from '@/lib/hydrant-checking';
import { useIsMobile } from '@/lib/use-media-query';
import { MOBILE_TOP_CONTROLS_BOTTOM } from './mapConfig';
import { useOnlineStatus } from '@/lib/use-online-status';
import { haversineM, formatDistance, formatDuration, distToRouteM } from '@/lib/haversine';
import { type RankedHydrant } from '@/lib/nearest-hydrant';
import { playHazardChime } from '@/lib/chime';
import { MdLocalFireDepartment } from 'react-icons/md';
import {
  circleRing,
  findHydrantsNearFire,
  pickSupplyHydrant,
} from '@/lib/fire-response';
import { useSupplyLine } from '@/lib/use-supply-line';
import { placeView } from '@/lib/place-search';
import { layoutSupplyLine } from '@/lib/supply-layout';

const FIRST_USE_GUIDE_KEY = 'hydroscout:first-use-guide-v2';
const OTW_HYDRANT_KEY  = 'hydroscout_otw_hydrant_id';
const NO_AUTO_CLAIM_TARGETS: Hydrant[] = [];
const OTW_ROUTE_KEY    = 'hydroscout_otw_route';
const OTW_MIN_ZOOM     = 13;
const OTW_MAX_ZOOM     = 19;
const ROUTE_BUFFER_M   = 300;
const ROUTE_CORRIDOR_M = 300;

// Fire-truck response factor applied to the free-flow driving ETA. Mapbox has no
// emergency-vehicle profile, so we approximate: a responding fire truck (siren,
// right-of-way, exceeding limits, bypassing congestion) reaches the scene faster
// than an ordinary car obeying normal flow. 0.75 ≈ 25% faster than free-flow.
// Tune to match observed local response times.
const EMERGENCY_ETA_FACTOR = 0.75;
// Admins see every pin without AOR coloring. A shared constant (not a fresh
// `[]` per render) keeps the memoized map marker set from re-rendering on
// every dashboard update.
const NO_AOR_BARANGAYS: string[] = [];

// Nominatim reverse geocode; falls back to the coordinates on any failure.
async function reverseGeocode(lat: number, lng: number): Promise<string> {
  const fallback = `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
  try {
    const res = await fetch(
      `https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lng}&format=json`,
      { headers: { 'Accept-Language': 'en' } },
    );
    const data = await res.json() as { display_name?: string };
    return data.display_name ?? fallback;
  } catch {
    return fallback;
  }
}

export default function HydroScoutDashboard() {
  // Start on MapLibre immediately when no Mapbox token is configured, so we
  // never flash a broken Mapbox render before an effect can fall back.
  const [provider, setProvider] = useState<MapProvider>(
    () => (process.env.NEXT_PUBLIC_MAPBOX_TOKEN ? 'mapbox' : 'maplibre'),
  );
  const [autoFallback, setAutoFallback] = useState(
    () => !process.env.NEXT_PUBLIC_MAPBOX_TOKEN,
  );
  const [userOverride, setUserOverride] = useState(false);
  const [mapViewport, setMapViewport] = useState<{ center: { lat: number; lng: number }; zoom: number } | null>(null);
  const [is3D, setIs3D] = useState(false);
  const [responseActionContainer, setResponseActionContainer] = useState<HTMLDivElement | null>(null);
  const [responseStatusContainer, setResponseStatusContainer] = useState<HTMLDivElement | null>(null);
  const [activeStatuses, setActiveStatuses] = useState<ReadonlySet<HydrantStatus>>(() => new Set(DEFAULT_VISIBLE_STATUSES));
  const [selectedHydrant, setSelectedHydrant] = useState<Hydrant | null>(null);
  // Place chosen in the search bar; shown until the search is cleared. Never
  // persisted: Mapbox results may not be stored (Product Terms §2.7.2).
  const [searchPin, setSearchPin] = useState<SearchPin | null>(null);
  const [showFullDetails, setShowFullDetails] = useState(false);
  const [showEdit, setShowEdit] = useState(false);
  const [showReport, setShowReport] = useState(false);
  const [showReports, setShowReports] = useState(false);
  const [showHydrantChecking, setShowHydrantChecking] = useState(false);
  const [showAccount, setShowAccount] = useState(false);
  const [showOpsDashboard, setShowOpsDashboard] = useState(false);
  const [showAdminDashboard, setShowAdminDashboard] = useState(false);
  const [showPinHydrant,   setShowPinHydrant]   = useState(false);
  const [addHydrantMode,   setAddHydrantMode]   = useState(false);
  const [pendingLocation,  setPendingLocation]  = useState<{ lat: number; lng: number; address: string } | null>(null);
  const [storedUserLocation, setUserLocation] = useState<{ lat: number; lng: number } | null>(null);
  const [otwHydrant,       setOtwHydrant]       = useState<Hydrant | null>(null);
  const [otwRoute,         setOtwRoute]         = useState<[number, number][] | null>(null);
  const [viewingUser, setViewingUser] = useState<ViewingUser | null>(null);
  const [geoError, setGeoError] = useState<string | null>(null);
  // Hydrant pending a "route anyway?" confirmation because it's not operational.
  const [nonOperationalConfirm, setNonOperationalConfirm] = useState<Hydrant | null>(null);

  // Nearest hydrant state
  const [nearestHydrant, setNearestHydrant] = useState<RankedHydrant | null>(null);
  const [nearestPanelOpen, setNearestPanelOpen] = useState(false);
  const [otwMeta, setOtwMeta] = useState<{ distanceM: number; durationS: number } | null>(null);
  // OTW hazard panel minimized state — lifted here so tapping the map can collapse it.
  const [hazardPanelMinimized, setHazardPanelMinimized] = useState(false);

  // Fire incident: pin mode (next map tap places the fire), the pinned fire,
  // and the hydrant the user picked to run the supply line from (null → the
  // nearest operational one is used).
  const [firePinMode,        setFirePinMode]        = useState(false);
  const [selectedFireId, setSelectedFireId] = useState<string | null>(null);
  const [movingFireId, setMovingFireId] = useState<string | null>(null);
  const fireWritePending = useRef(false);
  const [fireAddress, setFireAddress] = useState<{ key: string; address: string } | null>(null);
  const [fireSupplyChoice,   setFireSupplyChoice]   = useState<string | null>(null);
  const [firePanelMinimized, setFirePanelMinimized] = useState(false);

  const geoErrorTimerRef      = useRef<ReturnType<typeof setTimeout> | null>(null);
  const controllerRef         = useRef<MapController | null>(null);
  const panelScrollRef        = useRef<HTMLDivElement | null>(null);
  const mapScrollDragStartY   = useRef(0);
  const mapScrollDragStartTop = useRef(0);
  // Tears down the currently-armed long-press (timer + drift listeners). One
  // pending long-press at a time: a second finger landing (pinch) voids it.
  const longPressCleanupRef   = useRef<(() => void) | null>(null);
  const [mapScrollMode, setMapScrollMode] = useState(false);
  const otwFetchedForRef = useRef<string | null>(null);
  const otwRestoredRef  = useRef(false);
  const otwRouteRef     = useRef<[number, number][] | null>(null);
  const lastRouteFetchRef = useRef<number>(0);
  const ROUTE_FETCH_INTERVAL_MS = 10_000;

  const [lastSynced, setLastSynced] = useState<Date | null>(null);
  const [otwEdgePos, setOtwEdgePos] = useState<{ x: number; y: number; angle: number } | null>(null);
  const [deletedHydrant, setDeletedHydrant] = useState<{ id: string; name: string } | null>(null);
  const deletedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Connectivity — notify when the internet drops or is weak so users know the
  // hydrant locations they still see are coming from cache.
  const connection = useOnlineStatus();
  const [showReconnected, setShowReconnected] = useState(false);
  // Offline/weak toast auto-dismisses after a few seconds instead of sitting
  // on screen the whole time the connection is degraded.
  const [showConnectionToast, setShowConnectionToast] = useState(false);
  const wasOfflineRef = useRef(false);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const connectionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (connection === 'offline' || connection === 'weak') {
      wasOfflineRef.current = true;
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setShowReconnected(false);
      // Flash the offline/weak notice, then auto-dismiss after 3s. Re-runs on
      // each state change (e.g. offline→weak) so the message stays accurate.
      setShowConnectionToast(true);
      if (connectionTimerRef.current) clearTimeout(connectionTimerRef.current);
      connectionTimerRef.current = setTimeout(() => setShowConnectionToast(false), 3000);
    } else if (wasOfflineRef.current) {
      // Just came back — flash a brief confirmation, then auto-dismiss.
      wasOfflineRef.current = false;
      setShowConnectionToast(false);
      if (connectionTimerRef.current) clearTimeout(connectionTimerRef.current);
      setShowReconnected(true);
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = setTimeout(() => setShowReconnected(false), 3500);
    }
    return () => {
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      if (connectionTimerRef.current) clearTimeout(connectionTimerRef.current);
    };
  }, [connection]);

  // Splash screen — shown until BOTH the map is ready AND hydrant data has loaded
  const [splashDone, setSplashDone] = useState(false);
  const [splashFading, setSplashFading] = useState(false);
  const [showFirstUsePrompt, setShowFirstUsePrompt] = useState(false);
  const [showGuidedTour, setShowGuidedTour] = useState(false);
  const [mapReady, setMapReady] = useState(false);
  const splashStartedRef = useRef(false);

  const { user, role, accountType, stationId, aorBarangays, canUseDeviceLocation, activeResponseId } = useAuth();
  const sharedFires = useSharedFirePins();
  const { create: createSharedFirePin, move: moveSharedFirePin } = sharedFires;
  const fireIncident = sharedFires.pins.find(pin => pin.id === selectedFireId) ?? null;
  const userLocation = canUseDeviceLocation ? storedUserLocation : null;
  const locationAllowedRef = useRef(canUseDeviceLocation);
  useEffect(() => { locationAllowedRef.current = canUseDeviceLocation; }, [canUseDeviceLocation]);
  const isMobile = useIsMobile();
  // Fire response planning is for responders — the same roles that can route
  // (see DashboardOverlay). A pin restored from storage stays hidden for
  // anyone else rather than being wiped.
  const canPinFire = role === 'authorized' || role === 'head' || role === 'admin';
  const fire = canPinFire && fireIncident ? { ...fireIncident, address: fireAddress?.key === `${fireIncident.id}:${fireIncident.lat}:${fireIncident.lng}` ? fireAddress.address : null } : null;
  const canEditFire = !!fireIncident && sharedFires.canEdit(fireIncident);
  const { hydrants, loading, error } = useHydrants();
  const occupancy = useHydrantOccupancy();

  // Apply real-time claims only to fire-response planning.
  // Keep the original hydrants feed unchanged for other map features.
  const hydrantsForFire = useMemo(
    () => hydrants.map(hydrant => ({
      ...hydrant,
      occupied: occupancy.claimsByHydrantId.has(hydrant.id),
    })),
    [hydrants, occupancy.claimsByHydrantId],
  );
  const checking = useHydrantChecking(stationId, role === 'admin');
  const { reports, loading: reportsLoading } = useReports();
  const hasPendingReports = reports.some((r) => r.status === 'pending');
  const [activeResponseIncident, setActiveResponseIncident] = useState<{ responseId: string; firePinId: string; lat: number; lng: number } | null>(null);

  useEffect(() => {
    if (!activeResponseId) return;
    return onSnapshot(doc(db, 'stationResponses', activeResponseId), snapshot => {
      const data = snapshot.data();
      const lat = data?.incidentLat;
      const lng = data?.incidentLng;
      if (
        data?.status === 'active' &&
        typeof data.firePinId === 'string' &&
        typeof lat === 'number' && Number.isFinite(lat) &&
        typeof lng === 'number' && Number.isFinite(lng)
      ) {
        setActiveResponseIncident({
          responseId: activeResponseId,
          firePinId: data.firePinId,
          lat,
          lng,
        });
      } else {
        setActiveResponseIncident(null);
      }
    }, error => {
      console.warn('Could not load the active response incident:', error);
    });
  }, [activeResponseId]);

  const responseMatchesSelectedFire =
    !!activeResponseId &&
    activeResponseIncident?.responseId === activeResponseId &&
    activeResponseIncident.firePinId === fire?.id;

  const tourSteps = useMemo<FirstUseTourStep[]>(() => {
    const steps: FirstUseTourStep[] = [
      { selector: '[data-guide-target="search"]', title: 'Find a hydrant', description: 'Search a place, barangay, or hydrant ID. You can also select any hydrant pin on the map.' },
      { selector: '[data-guide-target="filters"]', title: 'Filter the map', description: 'Use these status filters to focus on operational, reduced-pressure, out-of-service, or temporarily unavailable hydrants.' },
    ];
    if (role === 'head') {
      steps.push({ selector: '[data-guide-target="station-activity"]', title: 'Monitor station activity', description: 'Open Station Activity to review login requests, fire updates, and other notices for your station.' });
    }
    if (accountType === 'station' || role === 'authorized' || role === 'head') {
      steps.push({ selector: '[data-guide-target="controls"]', title: 'Use responder tools', description: 'Use these controls to locate yourself, find the nearest hydrant, record checks, report issues, and start permitted field actions.' });
    } else {
      steps.push({ selector: '[data-guide-target="controls"]', title: 'Use map controls', description: 'Use these controls to locate yourself, find the nearest hydrant, change the map view, and zoom.' });
    }
    steps.push({ selector: '[data-guide-target="map"]', title: 'Inspect before acting', description: 'Select a hydrant to review its status and details. Enable location when needed, then confirm field conditions on site before operational use.' });
    return steps;
  }, [accountType, role]);

  useEffect(() => {
    if (!splashDone || role === null || role === 'admin' || localStorage.getItem(FIRST_USE_GUIDE_KEY)) return;
    setShowFirstUsePrompt(true);
  }, [role, splashDone]);

  const declineFirstUseGuide = useCallback(() => {
    localStorage.setItem(FIRST_USE_GUIDE_KEY, 'declined');
    setShowFirstUsePrompt(false);
  }, []);

  const startFirstUseGuide = useCallback(() => {
    setShowFirstUsePrompt(false);
    setShowGuidedTour(true);
  }, []);

  const finishFirstUseGuide = useCallback(() => {
    localStorage.setItem(FIRST_USE_GUIDE_KEY, 'completed');
    setShowGuidedTour(false);
  }, []);

  useEffect(() => {
    if (!loading && mapReady && !splashStartedRef.current) {
      splashStartedRef.current = true;
      setSplashFading(true);
      const t = setTimeout(() => setSplashDone(true), 500);
      return () => clearTimeout(t);
    }
  }, [loading, mapReady]);

  // Warm the split-out chunks once the map is up and idle: opening them later
  // is instant, and the service worker caches the chunks so they still open
  // when the device is offline in the field.
  useEffect(() => {
    if (!mapReady) return;
    const t = setTimeout(() => {
      import('./OperationsDashboard').catch(() => {});
      import('./AdminDashboard').catch(() => {});
      import('./PinHydrantModal').catch(() => {});
    }, 2500);
    return () => clearTimeout(t);
  }, [mapReady]);

  useEffect(() => {
    // Stamp the sync time whenever the live hydrant feed delivers new data —
    // this is inherently a reaction to an external subscription, not derivable.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (!loading) setLastSynced(new Date());
  }, [loading, hydrants]);

  useEffect(() => {
    if (otwHydrant) {
      localStorage.setItem(OTW_HYDRANT_KEY, otwHydrant.id);
    } else {
      localStorage.removeItem(OTW_HYDRANT_KEY);
      localStorage.removeItem(OTW_ROUTE_KEY);
    }
  }, [otwHydrant]);

  useEffect(() => {
    if (otwRoute) localStorage.setItem(OTW_ROUTE_KEY, JSON.stringify(otwRoute));
  }, [otwRoute]);


  useEffect(() => {
    if (loading || !hydrants.length || otwRestoredRef.current) return;
    otwRestoredRef.current = true;
    const savedId = localStorage.getItem(OTW_HYDRANT_KEY);
    if (!savedId) return;
    const hydrant = hydrants.find((h) => h.id === savedId);
    if (!hydrant) {
      localStorage.removeItem(OTW_HYDRANT_KEY);
      localStorage.removeItem(OTW_ROUTE_KEY);
      return;
    }
    // One-time restore of persisted OTW state after the hydrant list loads.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setOtwHydrant(hydrant);
    const savedRoute = localStorage.getItem(OTW_ROUTE_KEY);
    if (savedRoute) {
      try {
        setOtwRoute(JSON.parse(savedRoute) as [number, number][]);
        otwFetchedForRef.current = savedId;
      } catch { /* corrupt data */ }
    }
  }, [hydrants, loading]);

  useEffect(() => {
    if (!otwHydrant || !userLocation) {
      // Clear stale route state when the OTW target or GPS fix goes away.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setOtwRoute(null);
      setOtwMeta(null);
      otwFetchedForRef.current = null;
      return;
    }

    // Rate limit: only re-fetch if hydrant changed OR enough time has passed
    const now = Date.now();
    const hydrantChanged = otwFetchedForRef.current !== otwHydrant.id;
    const rateLimitOk = now - lastRouteFetchRef.current >= ROUTE_FETCH_INTERVAL_MS;
    if (!hydrantChanged && !rateLimitOk) return;

    otwFetchedForRef.current = otwHydrant.id;
    lastRouteFetchRef.current = now;

    let cancelled = false;
    const token = process.env.NEXT_PUBLIC_MAPBOX_TOKEN;
    const coords = `${userLocation.lng},${userLocation.lat};${otwHydrant.lng},${otwHydrant.lat}`;

    // Mapbox Directions: request duration + distance in addition to geometry
    const url = token
      ? `https://api.mapbox.com/directions/v5/mapbox/driving/${coords}?geometries=geojson&overview=full&annotations=duration,distance&access_token=${token}`
      : `https://router.project-osrm.org/route/v1/driving/${coords}?geometries=geojson&overview=full`;

    fetch(url)
      .then((r) => {
        if (!r.ok) throw new Error(`Directions API ${r.status}`);
        return r.json();
      })
      .then((data: { routes?: Array<{ geometry: { coordinates: [number, number][] }; distance: number; duration: number }> }) => {
        if (cancelled) return;
        const route = data.routes?.[0];
        if (!route) return;
        if (route.geometry?.coordinates?.length) setOtwRoute(route.geometry.coordinates);
        // Extract road distance + ETA. The ETA is scaled by the fire-truck
        // response factor since an emergency vehicle beats ordinary-car flow.
        if (typeof route.distance === 'number' && typeof route.duration === 'number') {
          setOtwMeta({
            distanceM: Math.round(route.distance),
            durationS: Math.round(route.duration * EMERGENCY_ETA_FACTOR),
          });
        }
      })
      .catch((err) => {
        console.warn('[Directions API] fetch failed, keeping last route:', err);
        // Don't clear existing route on error — graceful degradation
      });

    return () => { cancelled = true; };
  }, [otwHydrant, userLocation, ROUTE_FETCH_INTERVAL_MS]);

  const lastFitTargetRef = useRef<string | null>(null);
  useEffect(() => {
    otwRouteRef.current = otwRoute;
    if (!otwRoute) {
      lastFitTargetRef.current = null;
      controllerRef.current?.setZoomLimits(null, null);
      return;
    }
    controllerRef.current?.setZoomLimits(OTW_MIN_ZOOM, OTW_MAX_ZOOM);
    // Frame the route once per routing target. The route refreshes every ~10 s
    // while en route (each refetch is a new array), and re-fitting on each one
    // yanked the camera away from wherever the responder had panned and burned
    // a full camera animation + tile fetch cycle each time. "Show full route"
    // in the OTW banner re-frames on demand.
    const targetId = otwHydrant?.id ?? null;
    if (targetId && lastFitTargetRef.current !== targetId) {
      lastFitTargetRef.current = targetId;
      controllerRef.current?.fitRoute(otwRoute);
    }
  }, [otwRoute, otwHydrant]);

  // Offline, Mapbox can't fetch styles/tiles (they aren't service-worker
  // unavailable), so switch to MapLibre proactively. MapLibre is the
  // token-free fallback renderer for the dashboard.
  useEffect(() => {
    if (connection === 'offline' && !userOverride) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setProvider('maplibre');
    }
  }, [connection, userOverride]);

  const handleMapboxError = useCallback(
    (error: unknown) => {
      console.warn('Mapbox failed to load, falling back to MapLibre:', error);
      setAutoFallback(true);
      if (!userOverride) setProvider('maplibre');
    },
    [userOverride],
  );

  const handleToggleProvider = useCallback(() => {
    setUserOverride(true);
    const ctrl = controllerRef.current;
    if (ctrl) {
      // Both GL renderers use the same zoom scale, so the viewport carries over as-is.
      setMapViewport({ center: ctrl.getCenter(), zoom: ctrl.getZoom() });
    }
    // The incoming map mounts flat, so drop 3D on every switch.
    setIs3D(false);
    controllerRef.current?.setPitch(0);
    if (provider !== 'mapbox') {
      // User is manually switching back to Mapbox — clear the auto-fallback warning.
      setAutoFallback(false);
    }
    setProvider(provider === 'mapbox' ? 'maplibre' : 'mapbox');
  }, [provider]);

  const handleMapReady = useCallback((controller: MapController) => {
    controllerRef.current = controller;
    setMapReady(true);
    if (otwRouteRef.current) {
      requestAnimationFrame(() => {
        controller.setZoomLimits(OTW_MIN_ZOOM, OTW_MAX_ZOOM);
        controller.fitRoute(otwRouteRef.current!);
      });
    }
  }, []);

  const handleToggle3D = useCallback(() => {
    setIs3D((prev) => {
      const next = !prev;
      controllerRef.current?.setPitch(next ? 60 : 0);
      return next;
    });
  }, []);

  const hasAutoLocatedRef = useRef(false);
  useEffect(() => {
    if (hasAutoLocatedRef.current || !mapReady || !userLocation) return;
    hasAutoLocatedRef.current = true;
    controllerRef.current?.flyTo(userLocation.lat, userLocation.lng, 17);
  }, [mapReady, userLocation]);

  // GPS is requested only by explicit map actions below.
  // Incident-only continuous tracking uses its separate controller.
  const geoErrorRef = useRef<GeolocationPositionError | null>(null);

  const showGeoError = useCallback((msg: string) => {
    setGeoError(msg);
    if (geoErrorTimerRef.current) clearTimeout(geoErrorTimerRef.current);
    geoErrorTimerRef.current = setTimeout(() => setGeoError(null), 8000);
  }, []);

  const handleLocate = useCallback(() => {
    if (!locationAllowedRef.current) { showGeoError('Enable location sharing in Location privacy first.'); return; }
    if (userLocation) {
      controllerRef.current?.flyTo(userLocation.lat, userLocation.lng, 17);
      return;
    }
    if (!('geolocation' in navigator)) {
      showGeoError('Geolocation is not supported by this browser.');
      return;
    }
    if (!window.isSecureContext) {
      showGeoError('Location needs a secure connection. Open the app over HTTPS or http://localhost.');
      return;
    }
    const onSuccess = (pos: GeolocationPosition) => {
      if (!locationAllowedRef.current) return;
      geoErrorRef.current = null;
      const loc = { lat: pos.coords.latitude, lng: pos.coords.longitude };
      setUserLocation(loc);
      controllerRef.current?.flyTo(loc.lat, loc.lng, 17);
    };
    const onFinalError = (err: GeolocationPositionError) => {
      geoErrorRef.current = err;
      showGeoError(
        err.code === err.PERMISSION_DENIED
          ? 'Location permission is blocked. Enable it in your browser settings.'
          : err.code === err.POSITION_UNAVAILABLE
          ? 'Could not get a location fix. Try a normal Chrome/Edge window or a device with GPS.'
          : err.code === err.TIMEOUT
          ? 'Timed out getting your location. Try again in a moment.'
          : 'Could not determine your location. Please try again.',
      );
    };
    if (!locationAllowedRef.current) { showGeoError("Enable location sharing in Location privacy first."); return; }
    navigator.geolocation.getCurrentPosition(
      onSuccess,
      (err) => {
        if (err.code === err.TIMEOUT || err.code === err.POSITION_UNAVAILABLE) {
          if (!locationAllowedRef.current) { showGeoError("Enable location sharing in Location privacy first."); return; }
          navigator.geolocation.getCurrentPosition(onSuccess, onFinalError, {
            enableHighAccuracy: false,
            timeout: 15000,
            maximumAge: 60000,
          });
          return;
        }
        onFinalError(err);
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 },
    );
  }, [userLocation, showGeoError]);

  const counts = useMemo(() => countByStatus(hydrants), [hydrants]);
  const filteredHydrants = useMemo(() => {
    // The OTW destination stays on the map even when its status is filtered out.
    let result = hydrants.filter((h) => activeStatuses.has(h.status) || (otwHydrant && h.id === otwHydrant.id));
    if (otwRoute && otwRoute.length >= 2) {
      result = result.filter(
        (h) => (otwHydrant && h.id === otwHydrant.id) || distToRouteM(h.lat, h.lng, otwRoute) <= ROUTE_BUFFER_M,
      );
    }
    return result;
  }, [activeStatuses, hydrants, otwRoute, otwHydrant]);
  // So does the selected hydrant, e.g. one found by ID in the search bar while
  // its status pill is off. The list is only copied when that pin is missing.
  const visibleHydrants = useMemo(() => {
    if (!selectedHydrant || filteredHydrants.some((h) => h.id === selectedHydrant.id)) return filteredHydrants;
    return [...filteredHydrants, selectedHydrant];
  }, [filteredHydrants, selectedHydrant]);

  // Compute which hydrant IDs are within the route corridor — used by DilimanMap
  // to visually distinguish route hydrants from off-route ones.
  // Also derive hazard list: non-operational hydrants along the route.
  const { nearRouteIds, routeHazards } = useMemo(() => {
    if (!otwRoute || otwRoute.length < 2) {
      return { nearRouteIds: null, routeHazards: [] };
    }
    const ids = new Set<string>();
    const hazards: typeof hydrants = [];
    for (const h of hydrants) {
      if (distToRouteM(h.lat, h.lng, otwRoute) <= ROUTE_CORRIDOR_M) {
        ids.add(h.id);
        if (h.status === 'out' || h.status === 'reduced') {
          hazards.push(h);
        }
      }
    }
    return { nearRouteIds: ids, routeHazards: hazards };
  }, [hydrants, otwRoute]);

  // Fire response: hydrants inside the radius, the supply hydrant, and the
  // overlay the map draws. Keyed on the fire's coordinates (not the incident
  // object) so the address arriving doesn't rebuild the map overlay.
  const fireLat = fire?.lat;
  const fireLng = fire?.lng;
  const fireSearch = useMemo(
    () => (fireLat === undefined || fireLng === undefined
      ? null
      : findHydrantsNearFire(hydrantsForFire, { lat: fireLat, lng: fireLng })),
    [hydrantsForFire, fireLat, fireLng],
  );
  const fireRanking = fireSearch;
  const fireSearchRadiusM = fireSearch?.radiusM ?? 1000;
  const currentResponseIncident = activeResponseIncident?.responseId === activeResponseId ? activeResponseIncident : null;
  // Follow the live pin if the fire was moved after the response started.
  const liveResponsePin = currentResponseIncident
    ? sharedFires.pins.find(pin => pin.id === currentResponseIncident.firePinId)
    : undefined;
  const responseFireLat = liveResponsePin?.lat ?? currentResponseIncident?.lat;
  const responseFireLng = liveResponsePin?.lng ?? currentResponseIncident?.lng;
  const activeResponseSearch = useMemo(() => responseFireLat !== undefined && responseFireLng !== undefined
    ? findHydrantsNearFire(hydrantsForFire, { lat: responseFireLat, lng: responseFireLng })
    : null, [responseFireLat, responseFireLng, hydrantsForFire]);
  const activeResponseSearchRadiusM = activeResponseSearch?.radiusM ?? null;
  const responderHideRadiusM = activeResponseSearchRadiusM ?? 1000;

  // Auto-claim: a responder who reaches an operational or reduced-pressure
  // hydrant (the fire's list or the route target) claims it for the response.
  const responseFirePinId = currentResponseIncident?.firePinId ?? null;
  const canClaimHydrantRole = role === 'authorized' || role === 'head' || role === 'admin';
  const autoClaimTargets = useMemo(() => (
    user && activeResponseId && responseFirePinId && activeResponseSearch
      ? selectAutoClaimTargets({
        candidates: activeResponseSearch.inRadius.map(candidate => candidate.hydrant),
        routeTarget: otwHydrant,
        claims: occupancy.claims,
        uid: user.uid,
        responseId: activeResponseId,
      })
      : NO_AUTO_CLAIM_TARGETS
  ), [user, activeResponseId, responseFirePinId, activeResponseSearch, otwHydrant, occupancy.claims]);
  const [autoClaimNotice, setAutoClaimNotice] = useState<{
    hydrantId: string; name: string; firePinId: string; undoing: boolean; error: string | null;
  } | null>(null);
  const autoClaimTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (autoClaimTimerRef.current) clearTimeout(autoClaimTimerRef.current); }, []);
  const handleAutoClaimed = useCallback((hydrant: Hydrant, firePinId: string) => {
    setAutoClaimNotice({ hydrantId: hydrant.id, name: hydrant.name, firePinId, undoing: false, error: null });
    if (autoClaimTimerRef.current) clearTimeout(autoClaimTimerRef.current);
    autoClaimTimerRef.current = setTimeout(() => setAutoClaimNotice(null), 10_000);
  }, []);
  const handleUndoAutoClaim = useCallback(async () => {
    if (!autoClaimNotice || autoClaimNotice.undoing) return;
    if (autoClaimTimerRef.current) clearTimeout(autoClaimTimerRef.current);
    const notice = autoClaimNotice;
    setAutoClaimNotice({ ...notice, undoing: true, error: null });
    try {
      await requestHydrantOccupancy('release', notice.hydrantId, notice.firePinId);
      setAutoClaimNotice(null);
    } catch (err) {
      setAutoClaimNotice({ ...notice, undoing: false, error: err instanceof Error ? err.message : 'Could not release the hydrant.' });
    }
  }, [autoClaimNotice]);
  useHydrantAutoClaim({
    enabled: canUseDeviceLocation && canClaimHydrantRole && occupancy.ready,
    responseId: activeResponseId ?? null,
    firePinId: responseFirePinId,
    targets: autoClaimTargets,
    onClaimed: handleAutoClaimed,
  });
  // Distance from the response's own GPS loop; selecting a boolean re-renders
  // the dashboard only when the responder crosses the radius.
  const responderOutsideRange = useResponseVisibility(visibility => (
    activeResponseId && visibility?.responseId === activeResponseId && visibility.distanceM !== null
      ? visibility.distanceM > responderHideRadiusM
      : null
  ));
  const hideUnitLocationsWhileResponding = !!activeResponseId && (responderOutsideRange
    ?? (!userLocation || responseFireLat === undefined || responseFireLng === undefined
      || haversineM(userLocation.lat, userLocation.lng, responseFireLat, responseFireLng) > responderHideRadiusM));
  const fireSupply = useMemo(
    () => (fireRanking ? pickSupplyHydrant(fireRanking.inRadius, fireSupplyChoice) : null),
    [fireRanking, fireSupplyChoice],
  );
  // Hose and truck estimate for that line; starts from the straight-line
  // distance and switches to the routed one when it arrives.
  const supplyLine = useSupplyLine(fire, fireSupply);
  const fireOverlay = useMemo<FireOverlay | null>(() => {
    if (fireLat === undefined || fireLng === undefined || !fireRanking) return null;
    let supply: FireOverlay['supply'] = null;
    if (fireSupply) {
      const ready = supplyLine?.estimate.status === 'ready' ? supplyLine.estimate : null;
      const path = supplyLine?.path ?? null;
      // Trucks and label sit on the routed line up to where the engine parks
      // on the street (never on the off-street stretch to a fire inside a
      // building), or on the straight stand-in.
      const { labelAt, trucks } = layoutSupplyLine(
        supplyLine?.supplyPath ?? [[fireSupply.hydrant.lng, fireSupply.hydrant.lat], [fireLng, fireLat]],
        ready,
      );
      supply = {
        hydrantId: fireSupply.hydrant.id,
        lat: fireSupply.hydrant.lat,
        lng: fireSupply.hydrant.lng,
        // `~` marks a straight-line estimate drawn before (or without) a route.
        label: ready
          ? `${ready.distance.source === 'straight-line' ? '~' : ''}${formatDistance(ready.hoseLengthM)}`
          : formatDistance(fireSupply.distanceM),
        path,
        labelAt,
        trucks,
      };
    }
    return {
      lat: fireLat,
      lng: fireLng,
      radiusM: fireSearchRadiusM,
      zoneIds: new Set(fireRanking.inRadius.map((c) => c.hydrant.id)),
      supply,
    };
  }, [fireLat, fireLng, fireRanking, fireSearchRadiusM, fireSupply, supplyLine]);

  // Chime once when hazards first appear during OTW mode
  const prevHazardCountRef = useRef(0);
  useEffect(() => {
    if (!otwHydrant) { prevHazardCountRef.current = 0; return; }
    if (routeHazards.length > 0 && prevHazardCountRef.current === 0) playHazardChime();
    prevHazardCountRef.current = routeHazards.length;
  }, [routeHazards.length, otwHydrant]);

  useEffect(() => {
    if (!selectedHydrant || loading) return;
    const fresh = hydrants.find((h) => h.id === selectedHydrant.id);
    if (!fresh) {
      const removed = { id: selectedHydrant.id, name: selectedHydrant.name };
      // React to the selected hydrant being deleted from the live feed.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setSelectedHydrant(null);
      setShowFullDetails(false);
      setShowEdit(false);
      setShowReport(false);
      setDeletedHydrant(removed);
      if (deletedTimerRef.current) clearTimeout(deletedTimerRef.current);
      deletedTimerRef.current = setTimeout(() => setDeletedHydrant(null), 6000);
    } else if (fresh !== selectedHydrant) {
      setSelectedHydrant(fresh);
    }
  }, [hydrants, selectedHydrant, loading]);

  const handleSelectStatus = useCallback((status: HydrantStatus) => {
    setActiveStatuses((prev) => {
      const next = new Set(prev);
      if (!next.delete(status)) next.add(status);
      return next;
    });
  }, []);

  const handleSelectHydrant = useCallback((hydrant: Hydrant) => {
    setSelectedHydrant(hydrant);
    setShowFullDetails(false);
    setShowEdit(false);
    setShowReport(false);
    controllerRef.current?.flyTo(hydrant.lat, hydrant.lng, 16);
  }, []);

  const handleHydrantCheck = useCallback(async (hydrant: Hydrant, status: HydrantCheckStatus) => {
    if (!user || !checking.selectedSession || checking.selectedSession.status !== 'active') return;
    const displayName = user.displayName?.trim() || user.email?.split('@')[0] || 'Responder';
    await recordHydrantCheck(checking.selectedSession, hydrant, { uid: user.uid, displayName, status });
  }, [checking.selectedSession, user]);

  const handleCloseAll = useCallback(() => {
    if (selectedHydrant || nearestHydrant) controllerRef.current?.zoomOut();
    setSelectedHydrant(null);
    setShowFullDetails(false);
    setShowEdit(false);
    setShowReport(false);
    setNearestPanelOpen(false);
    setNearestHydrant(null);
    setNonOperationalConfirm(null);
  }, [selectedHydrant, nearestHydrant]);

  // Reset the hazard panel back to expanded whenever OTW mode ends.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (!otwHydrant) setHazardPanelMinimized(false);
  }, [otwHydrant]);

  // Tapping empty map closes any open panels and, during OTW, collapses the
  // route-hazard window so it's out of the way while navigating.
  const handleMapBackgroundClick = useCallback(() => {
    handleCloseAll();
    if (otwHydrant) setHazardPanelMinimized(true);
    // Same for the fire card on phones, where it covers part of the map.
    if (isMobile) setFirePanelMinimized(true);
  }, [handleCloseAll, otwHydrant, isMobile]);

  const handleCloseFullDetails = useCallback(() => setShowFullDetails(false), []);
  const handleCloseEdit        = useCallback(() => setShowEdit(false), []);
  const handleCloseReport      = useCallback(() => setShowReport(false), []);

  const handleViewUser = useCallback((name: string, role: string) => {
    setViewingUser({ name, role });
  }, []);

  // Actually enters route mode for `hydrant` — the geolocation dance that used
  // to live directly inside handleRoute. Split out so the non-operational
  // confirm toast can trigger it after the user chooses "Route Anyway".
  const proceedRoute = useCallback((hydrant: Hydrant) => {
    if (!locationAllowedRef.current) { showGeoError('Enable location sharing in Location privacy first.'); return; }
    // Already have a fix — enter route mode immediately.
    if (userLocation) {
      setOtwHydrant(hydrant);
      if (isMobile) setSelectedHydrant(null);
      return;
    }

    // We already know location is blocked — don't enter route mode at all.
    const prevErr = geoErrorRef.current;
    if (prevErr && prevErr.code === prevErr.PERMISSION_DENIED) {
      showGeoError('Location permission is blocked — enable it to route.');
      return;
    }
    if (!('geolocation' in navigator)) {
      showGeoError('Location isn’t available on this device — routing needs your position.');
      return;
    }

    const onSuccess = (pos: GeolocationPosition) => {
      if (!locationAllowedRef.current) return;
      geoErrorRef.current = null;
      setUserLocation({ lat: pos.coords.latitude, lng: pos.coords.longitude });
      // Only enter route mode once we actually have a position.
      setOtwHydrant(hydrant);
      if (isMobile) setSelectedHydrant(null);
    };
    const onFinalError = (err: GeolocationPositionError) => {
      geoErrorRef.current = err;
      // Location blocked/unavailable → do NOT enter route mode (no En Route banner).
      showGeoError(
        err.code === err.PERMISSION_DENIED
          ? 'Location permission is blocked — enable it to route.'
          : 'Could not get your location — routing unavailable.',
      );
    };
    if (!locationAllowedRef.current) { showGeoError("Enable location sharing in Location privacy first."); return; }
    navigator.geolocation.getCurrentPosition(
      onSuccess,
      (err) => {
        if (err.code === err.TIMEOUT || err.code === err.POSITION_UNAVAILABLE) {
          if (!locationAllowedRef.current) { showGeoError("Enable location sharing in Location privacy first."); return; }
          navigator.geolocation.getCurrentPosition(onSuccess, onFinalError, {
            enableHighAccuracy: false,
            timeout: 15000,
            maximumAge: 60000,
          });
          return;
        }
        onFinalError(err);
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 },
    );
  }, [userLocation, showGeoError, isMobile]);

  const handleRoute = useCallback(() => {
    if (!selectedHydrant) return;

    // Non-operational hydrant — confirm before entering route mode instead of
    // silently sending a responder toward a hydrant that may not work.
    if (selectedHydrant.status !== 'operational') {
      setNonOperationalConfirm(selectedHydrant);
      playHazardChime();
      return;
    }

    proceedRoute(selectedHydrant);
  }, [selectedHydrant, proceedRoute]);

  const handleConfirmNonOperationalRoute = useCallback(() => {
    if (nonOperationalConfirm) proceedRoute(nonOperationalConfirm);
    setNonOperationalConfirm(null);
  }, [nonOperationalConfirm, proceedRoute]);

  const handleCancelOtw = useCallback(() => {
    const ctrl = controllerRef.current;
    if (ctrl) {
      ctrl.setZoomLimits(null, null);
      const center = ctrl.getCenter();
      ctrl.flyTo(center.lat, center.lng, Math.max(ctrl.getZoom() - 3, 12));
    }
    setOtwHydrant(null);
    setOtwRoute(null);
    setOtwMeta(null);
    otwFetchedForRef.current = null;
    lastRouteFetchRef.current = 0;
  }, []);

  const handleRouteDismiss = useCallback(() => {
    setSelectedHydrant(null);
    setShowFullDetails(false);
    setShowEdit(false);
    setShowReport(false);
    setNonOperationalConfirm(null);
  }, []);

  const handleOpenAccount = useCallback(() => {
    setShowAccount(true);
  }, []);

  const handleToggleAddHydrant = useCallback(() => {
    setAddHydrantMode((prev) => {
      if (!prev) {
        setFirePinMode(false);
        setSelectedHydrant(null);
        setShowFullDetails(false);
        setShowEdit(false);
        setShowReport(false);
      } else {
        setPendingLocation(null);
      }
      return !prev;
    });
  }, []);

  const handleMapClick = useCallback(async (lat: number, lng: number) => {
    controllerRef.current?.flyTo(lat, lng, 17);
    setPendingLocation({ lat, lng, address: 'Loading…' });
    const address = await reverseGeocode(lat, lng);
    setPendingLocation({ lat, lng, address });
  }, []);

  /* ── Fire incident ── */

  // Frames the whole search radius in the part of the map the fire panel
  // leaves visible: left of it on desktop, above the bottom card on phones.
  const fitFireRadius = useCallback((lat: number, lng: number) => {
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const padding = isMobile
      ? { top: 8.5 * rem, bottom: window.innerHeight * 0.42 + 6.5 * rem, left: 24, right: 24 }
      : { top: 6 * rem, bottom: 2 * rem, left: 5 * rem, right: 23 * rem };
    // Too little room left (e.g. a phone in landscape) — plain padding beats
    // a camera the map refuses to fit.
    const roomY = window.innerHeight - padding.top - padding.bottom;
    const roomX = window.innerWidth - padding.left - padding.right;
    controllerRef.current?.fitRoute(
      circleRing(lat, lng, fireSearchRadiusM, 16),
      roomY < 160 || roomX < 160 ? 48 : padding,
    );
  }, [fireSearchRadiusM, isMobile]);

  // Moves (or first places) the fire and looks up its address. Moving the pin
  // keeps the incident's original timestamp; the address lookup only lands if
  // the pin hasn't moved again since.
  const selectedFireLat = fireIncident?.lat;
  const selectedFireLng = fireIncident?.lng;
  useEffect(() => {
    if (!selectedFireId || selectedFireLat === undefined || selectedFireLng === undefined) return;
    let active = true;
    const key = `${selectedFireId}:${selectedFireLat}:${selectedFireLng}`;
    void reverseGeocode(selectedFireLat, selectedFireLng).then(address => { if (active) setFireAddress({ key, address }); });
    return () => { active = false; };
  }, [selectedFireId, selectedFireLat, selectedFireLng]);

  // Map tap in fire-pin mode. A fresh spot gets a fresh supply-hydrant pick.
  const handleFirePin = useCallback((lat: number, lng: number) => {
    if (!canPinFire || fireWritePending.current) return;
    fireWritePending.current = true;
    setFirePinMode(false);
    setFirePanelMinimized(false);
    setFireSupplyChoice(null);
    const task = movingFireId ? moveSharedFirePin(movingFireId, lat, lng).then(() => movingFireId) : createSharedFirePin(lat, lng);
    setMovingFireId(null);
    void task.then(id => { setSelectedFireId(id); fitFireRadius(lat, lng); })
      .catch(() => showGeoError('Could not save shared fire incident. Check your connection and permissions.'))
      .finally(() => { fireWritePending.current = false; });
  }, [canPinFire, movingFireId, moveSharedFirePin, createSharedFirePin, fitFireRadius, showGeoError]);

  // Fire marker dragged. Keeps the user's supply pick if it's still in range.
  const handleFireMove = (lat: number, lng: number) => {
    if (!fireIncident || !canEditFire) return;
    void sharedFires.move(fireIncident.id, lat, lng).catch(() => showGeoError('Could not move the shared fire incident.'));
  };

  const handleToggleFirePinMode = useCallback(() => {
    if (firePinMode) {
      setFirePinMode(false);
      return;
    }
    // Pick modes are exclusive, and an open hydrant card would sit over the
    // map the user is about to tap.
    setMovingFireId(null);
    setFirePinMode(true);
    setAddHydrantMode(false);
    setPendingLocation(null);
    setSelectedHydrant(null);
    setShowFullDetails(false);
    setShowEdit(false);
    setShowReport(false);
    // On a phone the fire card covers the map being tapped; placing the pin
    // re-opens it.
    if (isMobile) setFirePanelMinimized(true);
  }, [firePinMode, isMobile]);

  const handleClearFire = () => {
    if (!fireIncident || !canEditFire) return;
    setFirePinMode(false);
    void sharedFires.clear(fireIncident.id).then(() => { setSelectedFireId(null); setFireSupplyChoice(null); })
      .catch(() => showGeoError('Could not clear the shared fire incident.'));
  };

  const handleRecenterFire = useCallback(() => {
    if (fireLat !== undefined && fireLng !== undefined) fitFireRadius(fireLat, fireLng);
  }, [fireLat, fireLng, fitFireRadius]);

  const handleExpandFirePanel = useCallback(() => {
    setFirePanelMinimized(false);
    // Phones only have room for one bottom-left card.
    if (otwHydrant) setHazardPanelMinimized(true);
  }, [otwHydrant]);

  // Esc backs out of fire-pin mode.
  useEffect(() => {
    if (!firePinMode) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setFirePinMode(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [firePinMode]);

  const handleTargetLocation = useCallback(() => {
    if (!locationAllowedRef.current) { showGeoError('Enable location sharing in Location privacy first.'); return; }
    // "Here" means the fire in fire-pin mode, a new hydrant in add mode.
    const placeAt = firePinMode ? handleFirePin : handleMapClick;
    if (userLocation) {
      placeAt(userLocation.lat, userLocation.lng);
      return;
    }
    if (!('geolocation' in navigator)) {
      showGeoError('Geolocation is not supported by this browser.');
      return;
    }
    if (!window.isSecureContext) {
      showGeoError('Location needs a secure connection. Open the app over HTTPS or http://localhost.');
      return;
    }
    const onSuccess = (pos: GeolocationPosition) => {
      if (!locationAllowedRef.current) return;
      const loc = { lat: pos.coords.latitude, lng: pos.coords.longitude };
      setUserLocation(loc);
      placeAt(loc.lat, loc.lng);
    };
    const onFinalError = (err: GeolocationPositionError) => {
      showGeoError(
        err.code === err.PERMISSION_DENIED
          ? 'Location permission is blocked. Enable it in your browser settings.'
          : err.code === err.POSITION_UNAVAILABLE
          ? 'Could not get a location fix. Try again on a device with GPS.'
          : 'Could not determine your location. Please try again.',
      );
    };
    if (!locationAllowedRef.current) { showGeoError("Enable location sharing in Location privacy first."); return; }
          navigator.geolocation.getCurrentPosition(onSuccess, onFinalError, {
      enableHighAccuracy: true,
      timeout: 15000,
      maximumAge: 30000,
    });
  }, [userLocation, firePinMode, handleFirePin, handleMapClick, showGeoError]);

  // Handle nearest hydrant selection — fly map to it
  const handleNearestHydrantSelect = useCallback((hydrant: RankedHydrant | null) => {
    setNearestHydrant(hydrant);
    if (hydrant) {
      controllerRef.current?.flyTo(hydrant.lat, hydrant.lng, 17);
    }
  }, []);

  const handleMapPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    // Only intercept touch/pen on the map layer; ignore mouse (map pans fine with mouse)
    if (e.pointerType === 'mouse') return;
    const el  = e.currentTarget;
    const pid = e.pointerId;
    const startX = e.clientX;
    const startY = e.clientY;
    mapScrollDragStartY.current = e.clientY;

    // A new finger landing always voids any pending long-press: two fingers is
    // a pinch, never a panel-scroll hold. Previously each pointerdown
    // overwrote a *shared* timer id, so the first finger's timer could no
    // longer be cancelled and fired 2 s into a pinch — stealing pointer
    // capture from the map mid-gesture and freezing panning until every
    // finger lifted. On real phones this read as the map "freezing for a few
    // seconds" while the CSS water animations kept running.
    longPressCleanupRef.current?.();

    const timer = setTimeout(() => {
      cleanup();
      const panel = panelScrollRef.current;
      // Only hijack the pointer when there is actually something to scroll —
      // capturing over a non-scrollable panel blocked map panning with zero
      // visible effect (another flavour of the "frozen map" report).
      if (!panel || panel.scrollHeight <= panel.clientHeight + 1) return;
      try {
        el.setPointerCapture(pid);
      } catch {
        return; // pointer already ended — nothing to capture
      }
      mapScrollDragStartTop.current = panel.scrollTop;
      setMapScrollMode(true);

      const onMove = (ev: PointerEvent) => {
        if (ev.pointerId !== pid || !panelScrollRef.current) return;
        const delta = mapScrollDragStartY.current - ev.clientY; // drag up → scroll down
        panelScrollRef.current.scrollTop = mapScrollDragStartTop.current + delta;
      };
      const onEnd = (ev: PointerEvent) => {
        if (ev.pointerId !== pid) return;
        setMapScrollMode(false);
        document.removeEventListener('pointermove', onMove);
        document.removeEventListener('pointerup', onEnd);
        document.removeEventListener('pointercancel', onEnd);
      };
      document.addEventListener('pointermove', onMove);
      document.addEventListener('pointerup', onEnd);
      // iOS frequently ends touches with pointercancel (system gestures,
      // incoming banners). Without it, scroll mode stuck on and its document
      // listeners leaked.
      document.addEventListener('pointercancel', onEnd);
    }, 2000);

    // Cancel the hold on pointer up / cancel, or when the finger drifts more
    // than 10 px (small jitter is normal on touch — don't break the hold).
    const onDriftOrEnd = (ev: PointerEvent) => {
      if (ev.pointerId !== pid) return;
      if (
        ev.type === 'pointermove' &&
        Math.hypot(ev.clientX - startX, ev.clientY - startY) <= 10
      ) return;
      cleanup();
    };
    const cleanup = () => {
      clearTimeout(timer);
      el.removeEventListener('pointermove',   onDriftOrEnd);
      el.removeEventListener('pointerup',     onDriftOrEnd);
      el.removeEventListener('pointercancel', onDriftOrEnd);
      if (longPressCleanupRef.current === cleanup) longPressCleanupRef.current = null;
    };
    longPressCleanupRef.current = cleanup;
    el.addEventListener('pointermove',   onDriftOrEnd);
    el.addEventListener('pointerup',     onDriftOrEnd);
    el.addEventListener('pointercancel', onDriftOrEnd);
  }, []);

  // Compute the off-screen edge indicator for the OTW hydrant
  const handleMapMove = useCallback(() => {
    if (!otwHydrant || !controllerRef.current) { setOtwEdgePos(null); return; }
    const pos = controllerRef.current.project(otwHydrant.lat, otwHydrant.lng);
    if (!pos) { setOtwEdgePos(null); return; }

    const { innerWidth: w, innerHeight: h } = window;
    const isOnScreen = pos.x >= 0 && pos.x <= w && pos.y >= 0 && pos.y <= h;
    if (isOnScreen) { setOtwEdgePos(null); return; }

    const cx = w / 2;
    const cy = h / 2;
    const dx = pos.x - cx;
    const dy = pos.y - cy;
    const angle = Math.atan2(dy, dx);
    const sideMargin = 56;
    // Keep indicator below the header: desktop header = 68px, mobile header+search ≈ 108px
    // Add circle radius (20px) so the circle doesn't overlap the header bar
    const topMin = (isMobile ? 108 : 68) + 20;
    const scaleX = Math.abs(dx) > 0 ? (cx - sideMargin) / Math.abs(dx) : Infinity;
    const scaleY = Math.abs(dy) > 0 ? (cy - sideMargin) / Math.abs(dy) : Infinity;
    const scale = Math.min(scaleX, scaleY);
    // Round to whole pixels and bail when nothing changed: this runs on every
    // map `move` event (per animation frame during pans/zooms), and each new
    // object re-rendered the entire dashboard tree per frame.
    const ex = Math.round(cx + dx * scale);
    const ey = Math.round(Math.max(topMin, cy + dy * scale));
    setOtwEdgePos((prev) =>
      prev && prev.x === ex && prev.y === ey && Math.abs(prev.angle - angle) < 0.01
        ? prev
        : { x: ex, y: ey, angle },
    );
  }, [otwHydrant, isMobile]);

  // Recompute when OTW hydrant changes (handleMapMove is recreated when otwHydrant changes)
  useEffect(() => { handleMapMove(); }, [handleMapMove]);

  // Stable identities for the overlay props so the memoized DashboardOverlay
  // (a ~950-line tree) isn't re-rendered by every GPS tick / map-move frame.
  const handleZoomIn        = useCallback(() => controllerRef.current?.zoomIn(), []);
  const handleZoomOut       = useCallback(() => controllerRef.current?.zoomOut(), []);
  const handleOverlayFlyTo  = useCallback((lat: number, lng: number, zoom?: number) => controllerRef.current?.flyTo(lat, lng, zoom), []);
  const handleGetMapCenter  = useCallback(() => controllerRef.current?.getCenter() ?? null, []);
  // Search bar place/barangay: frame areas and big sites, fly to spots; spots get a pin.
  const handleSearchPlace = useCallback((place: SearchPlaceSelection) => {
    const { lat, lng } = place.location;
    const view = placeView(place.kind, place.location);
    setSearchPin(view.pin ? { lat, lng, label: place.name } : null);
    if (view.fit) {
      const [west, south, east, north] = view.fit;
      // Room for the header + search row on top (filters + search on phones) and the side controls.
      controllerRef.current?.fitRoute([[west, south], [east, north]], { top: isMobile ? 170 : 140, bottom: 60, left: 60, right: 60 });
    } else {
      controllerRef.current?.flyTo(lat, lng, view.zoom);
    }
  }, [isMobile]);
  const handleClearSearchPlace = useCallback(() => setSearchPin(null), []);
  const handleViewFireNotification = useCallback((lat: number, lng: number) => {
    setSelectedHydrant(null);
    setShowFullDetails(false);
    setShowEdit(false);
    setShowReport(false);
    setShowReports(false);
    setNearestPanelOpen(false);
    setNearestHydrant(null);
    const pin = sharedFires.pins.find(item => item.lat === lat && item.lng === lng);
    const nextFireId = pin?.id ?? null;

    if (nextFireId !== selectedFireId) {
      setFireSupplyChoice(null);
    }

    setSelectedFireId(nextFireId);
    if (pin) setFirePanelMinimized(false);
    controllerRef.current?.flyTo(lat, lng, 17);
  }, [sharedFires.pins, selectedFireId]);
  const handleToggleReports = useCallback(() => setShowReports((v) => !v), []);
  const handleOpenDashboard = useCallback(() => setShowOpsDashboard(true), []);
  const handleOpenAdmin     = useCallback(() => setShowAdminDashboard(true), []);

  // Fire response panel — top-right on desktop (under the full-details / edit
  // sheets, which slide over it); on phones a bottom-left card that minimizes
  // to an edge tab and shares that spot with the OTW hazards card.
  let fireUi: React.ReactNode = null;
  if (fire && fireRanking) {
    const panel = (
      <FireResponsePanel
        incidentId={fire.id}
        occupancyClaims={occupancy.claimsByHydrantId}
        occupancyReady={occupancy.ready}
        occupancyError={occupancy.error}
        currentUid={user?.uid ?? null}
        activeResponseId={responseMatchesSelectedFire ? activeResponseId : null}
        canClaimHydrants={responseMatchesSelectedFire && (role === 'authorized' || role === 'head' || role === 'admin')}
        canReleaseOthers={role === 'admin'}
        lat={fire.lat}
        lng={fire.lng}
        address={fire.address}
        radiusM={fireSearchRadiusM}
        candidates={fireRanking.inRadius}
        nearestOutside={fireRanking.nearestOutside}
        supply={fireSupply}
        estimate={supplyLine?.estimate ?? null}
        routing={supplyLine?.routing ?? 'loading'}
        loading={loading}
        maxHeight={isMobile ? '42dvh' : 'calc(100dvh - 24rem)'}
        onSelectSupply={setFireSupplyChoice}
        onViewHydrant={handleSelectHydrant}
        onRecenter={handleRecenterFire}
        onMovePin={() => { if (fireIncident && canEditFire) { handleToggleFirePinMode(); setMovingFireId(fireIncident.id); } }}
        onClear={handleClearFire}
        canEdit={canEditFire}
        onDismiss={() => setSelectedFireId(null)}
        responseActionRef={setResponseActionContainer}
        responseStatusRef={setResponseStatusContainer}
        onMinimize={isMobile ? () => setFirePanelMinimized(true) : undefined}
      />
    );
    const hiddenByHazards = !!otwHydrant && !hazardPanelMinimized;
    if (!isMobile) {
      fireUi = <div className="pointer-events-none absolute right-4 top-[4.75rem] z-[1100] w-80">{panel}</div>;
    } else if (!firePanelMinimized && !hiddenByHazards) {
      fireUi = <div className="pointer-events-none absolute left-3 right-[4.75rem] z-[1150]" style={{ bottom: '5.5rem' }}>{panel}</div>;
    } else {
      fireUi = (
        <button
          onClick={handleExpandFirePanel}
          className="pointer-events-auto absolute left-0 z-[1150] flex flex-col items-center rounded-r-xl px-2 py-3 shadow-xl"
          style={{ bottom: otwHydrant ? '12rem' : '5.5rem', background: 'linear-gradient(135deg, #e0353b 0%, #f97316 100%)' }}
          aria-label="Show fire incident panel"
        >
          <MdLocalFireDepartment className="mb-1.5 h-4 w-4 text-white" />
          <span className="mb-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-white/25 px-1 text-[9px] font-bold text-white">
            {fireRanking.inRadius.length}
          </span>
          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
            <polyline points="9 18 15 12 9 6"/>
          </svg>
        </button>
      );
    }
  }

  return (
    <div className="relative h-dvh w-screen overflow-hidden">

      {/* ── Initial loading splash ── */}
      {!splashDone && (
        <div
          className={`pointer-events-none absolute inset-0 z-[9999] flex flex-col items-center justify-center bg-neutral-700 backdrop-blur-sm transition-opacity duration-500 ${splashFading ? 'opacity-0' : 'opacity-100'}`}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/Hydro-Scout%20Logo.png" alt="" className="mb-2 h-20 w-20 object-contain opacity-90" style={{ animation: 'bounce-dot 1.8s ease-in-out infinite' }} />
          <span className="mb-5 text-4xl font-extrabold tracking-tight text-white">
            Hydro-<span className="text-[#e0353b]">Scout</span>
          </span>
          <div className="flex gap-2">
            <span className="bounce-dot-1 h-2.5 w-2.5 rounded-full bg-[#FED42E]" />
            <span className="bounce-dot-2 h-2.5 w-2.5 rounded-full bg-[#FED42E]" />
            <span className="bounce-dot-3 h-2.5 w-2.5 rounded-full bg-[#FED42E]" />
          </div>
          <p className="mt-4 text-xs font-semibold tracking-widest text-white/50 uppercase">Loading map…</p>
        </div>
      )}

      {/* Map wrapper — detects 2-second touch hold to activate panel scroll mode */}
      <div
        data-guide-target="map"
        className="absolute inset-0"
        onPointerDown={handleMapPointerDown}
        style={{ touchAction: mapScrollMode ? 'none' : undefined }}
      >
        <MapView
          provider={provider}
          hydrants={visibleHydrants}
          aorBarangays={role === 'admin' ? NO_AOR_BARANGAYS : aorBarangays}
          selectedHydrantId={selectedHydrant?.id ?? null}
          onMapboxError={handleMapboxError}
          onMapReady={handleMapReady}
          onSelectHydrant={handleSelectHydrant}
          addHydrantMode={addHydrantMode}
          onMapClick={handleMapClick}
          onMapBackgroundClick={handleMapBackgroundClick}
          pendingPin={pendingLocation}
          is3D={is3D}
          userLocation={userLocation}
          otwHydrant={otwHydrant}
          otwRoute={otwRoute}
          nearRouteIds={nearRouteIds}
          initialCenter={mapViewport?.center}
          initialZoom={mapViewport?.zoom}
          onMapMove={handleMapMove}
          firePinMode={firePinMode}
          fire={fireOverlay}
          hideUnitLocations={hideUnitLocationsWhileResponding}
          searchPin={searchPin}
          onFirePin={handleFirePin}
          onFireMove={canEditFire ? handleFireMove : undefined}
          sharedFirePins={user ? sharedFires.pins.filter(pin => pin.id !== fire?.id) : []}
          onSelectFire={id => {
            const pin = sharedFires.pins.find(item => item.id === id);
            if (!pin) return;
            setSelectedFireId(id); setFirePanelMinimized(false); setFireSupplyChoice(null);
            setSelectedHydrant(null); setShowFullDetails(false);
            controllerRef.current?.flyTo(pin.lat, pin.lng, 17);
          }}
        />
      </div>

      {/* Scroll-mode toast */}
      {mapScrollMode && (
        <div className="pointer-events-none absolute inset-x-0 top-1/2 z-[2500] flex -translate-y-1/2 justify-center">
          <div className="flex items-center gap-2 rounded-full bg-black/65 px-4 py-2 shadow-xl backdrop-blur-sm">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="text-white">
              <line x1="12" y1="5" x2="12" y2="19"/><polyline points="19 12 12 19 5 12"/>
            </svg>
            <span className="text-[11px] font-bold text-white">Drag to scroll panel</span>
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="rotate-180 text-white">
              <line x1="12" y1="5" x2="12" y2="19"/><polyline points="19 12 12 19 5 12"/>
            </svg>
          </div>
        </div>
      )}
      {/* OTW off-screen hydrant indicator — pulsing edge arrow when hydrant is off viewport */}
      {otwHydrant && otwEdgePos && (
        <button
          className="pointer-events-auto absolute z-[2001] focus:outline-none"
          style={{ left: otwEdgePos.x, top: otwEdgePos.y, transform: 'translate(-50%, -50%)' }}
          onClick={() => controllerRef.current?.flyTo(otwHydrant.lat, otwHydrant.lng, 16)}
          title={`Go to ${otwHydrant.name}`}
        >
          <div className="flex flex-col items-center gap-1">
            <div className="relative flex items-center justify-center">
              <span className="absolute h-10 w-10 animate-ping rounded-full bg-red-500 opacity-60" />
              <div className="relative flex h-10 w-10 items-center justify-center rounded-full border-2 border-red-400 bg-red-700/90 shadow-xl backdrop-blur-sm">
                <svg
                  width="16" height="16" viewBox="0 0 24 24"
                  fill="none" stroke="white" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"
                  style={{ transform: `rotate(${otwEdgePos.angle * 180 / Math.PI}deg)` }}
                >
                  <line x1="5" y1="12" x2="19" y2="12"/>
                  <polyline points="12 5 19 12 12 19"/>
                </svg>
              </div>
            </div>
            <span className="rounded-full bg-red-900/85 px-2 py-0.5 text-[9px] font-bold text-white shadow backdrop-blur-sm">
              {otwHydrant.id}
            </span>
          </div>
        </button>
      )}

      <DashboardOverlay
        activeStatuses={activeStatuses}
        onSelectStatus={handleSelectStatus}
        counts={counts}
        provider={provider}
        autoFallback={autoFallback}
        onToggleProvider={handleToggleProvider}
        onZoomIn={handleZoomIn}
        onZoomOut={handleZoomOut}
        onLocate={handleLocate}
        onFlyTo={handleOverlayFlyTo}
        hydrants={hydrants}
        onSelectHydrant={handleSelectHydrant}
        getMapCenter={handleGetMapCenter}
        onSelectSearchPlace={handleSearchPlace}
        onClearSearchPlace={handleClearSearchPlace}
        onToggle3D={handleToggle3D}
        is3D={is3D}
        showReports={showReports}
        onToggleReports={handleToggleReports}
        onOpenAccount={handleOpenAccount}
        onOpenDashboard={handleOpenDashboard}
        onOpenAdmin={handleOpenAdmin}
        addHydrantMode={addHydrantMode}
        onToggleAddHydrant={handleToggleAddHydrant}
        hasPendingReports={hasPendingReports}
        onTargetLocation={handleTargetLocation}
        loading={loading}
        lastSynced={lastSynced}
        isOtw={!!otwHydrant}
        routeHazards={routeHazards}
        onSelectHazardHydrant={handleSelectHydrant}
        hazardPanelMinimized={hazardPanelMinimized}
        onHazardPanelMinimizedChange={setHazardPanelMinimized}
        firePinMode={firePinMode}
        fireActive={false}
        onToggleFirePin={handleToggleFirePinMode}
        onToggleChecking={() => setShowHydrantChecking(true)}
      />
      {showFirstUsePrompt && (
        <section className="pointer-events-auto absolute left-1/2 z-[2550] w-[min(25rem,calc(100vw-1.5rem))] -translate-x-1/2 rounded-xl border border-white/25 bg-white/95 p-3 shadow-xl backdrop-blur dark:bg-neutral-900/95" style={isMobile ? { top: 'calc(12rem + env(safe-area-inset-top, 0px))' } : { top: '5rem' }} aria-label="First-time user guide">
          <p className="text-sm font-extrabold text-neutral-900 dark:text-white">First time using Hydro-Scout?</p>
          <p className="mt-1 text-xs leading-relaxed text-neutral-600 dark:text-neutral-300">Take a short guide tailored to your account controls.</p>
          <div className="mt-3 flex justify-end gap-2">
            <button type="button" onClick={declineFirstUseGuide} className="rounded-lg px-3 py-1.5 text-xs font-bold text-neutral-600 hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-800">No, thanks</button>
            <button type="button" onClick={startFirstUseGuide} className="rounded-lg bg-[#e0353b] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#c42d32]">Yes, show me</button>
          </div>
        </section>
      )}
      {showGuidedTour && <FirstUseTour steps={tourSteps} onComplete={finishFirstUseGuide} />}

      <StationResponseControl fireIncident={fireIncident} firePins={sharedFires.pins} actionContainer={responseActionContainer}
        statusContainer={responseStatusContainer} onViewFireLocation={handleViewFireNotification} />
      {sharedFires.error && <p role="alert" className="pointer-events-auto absolute bottom-24 left-4 right-20 z-[2400] max-w-sm rounded-lg bg-white/95 p-3 text-xs text-red-600 shadow dark:bg-neutral-900">{sharedFires.error}</p>}

      {/* Fire-pin mode hint. Bottom-center on desktop (clear of the search bar
          and the side panels); under the search row on phones, pushed below
          the OTW banner when that's showing. */}
      {firePinMode && (
        <div
          className="pointer-events-none absolute left-1/2 z-[2050] -translate-x-1/2 anim-fade-scale"
          style={isMobile
            ? { top: `calc(${MOBILE_TOP_CONTROLS_BOTTOM} + ${otwHydrant ? '5rem' : '0.75rem'} + env(safe-area-inset-top, 0px))` }
            : { bottom: '1.5rem' }}
        >
          <div className="pointer-events-auto flex items-center gap-2.5 whitespace-nowrap rounded-full bg-neutral-900/90 py-1.5 pl-3 pr-1.5 shadow-xl backdrop-blur-sm">
            <span className="relative flex h-2.5 w-2.5">
              <span className="absolute inset-0 animate-ping rounded-full bg-[#f97316] opacity-75" />
              <span className="relative h-2.5 w-2.5 rounded-full bg-[#f97316]" />
            </span>
            <span className="text-xs font-semibold text-white">
              {isMobile ? 'Tap the map where the fire is' : 'Click the map where the fire is'}
            </span>
            <button
              onClick={handleToggleFirePinMode}
              className="rounded-full bg-white/15 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-white/25"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {fireUi}

      {/* ── Nearest Hydrant Panel — bottom-left, above map, below modals ──
          Raised further up on mobile so it clears the Mapbox attribution bar. */}
      <div style={{ position: "absolute", bottom: isMobile ? 48 : 32, left: 16, zIndex: 1100, pointerEvents: "none" }}>
        <NearestHydrantPanel
          userPosition={userLocation}
          onHydrantSelect={handleNearestHydrantSelect}
          selectedHydrantId={nearestHydrant?.id ?? null}
          isOpen={nearestPanelOpen}
          onOpen={() => { setNearestPanelOpen(true); if (isMobile) setFirePanelMinimized(true); }}
          onClose={() => { controllerRef.current?.zoomOut(); setNearestPanelOpen(false); setNearestHydrant(null); }}
          hideTrigger={isMobile}
        />
      </div>


      {/* OTW banner */}
      {otwHydrant && (
        <div
          className="pointer-events-auto absolute left-1/2 top-[4.75rem] z-[2000] -translate-x-1/2 w-[calc(100vw-1.5rem)] sm:w-auto anim-fade-scale"
          style={isMobile ? { top: `calc(${MOBILE_TOP_CONTROLS_BOTTOM} + 0.5rem + env(safe-area-inset-top, 0px))` } : undefined}
        >

          {/* Mobile (< sm): 2-row compact card */}
          <div className="flex flex-col sm:hidden rounded-2xl bg-red-900/90 px-3 py-2 shadow-xl backdrop-blur-sm gap-1.5">
            {/* Row 1: pulse · En Route · ID · name */}
            <div className="flex items-center gap-2 min-w-0">
              <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-red-400" />
              <span className="shrink-0 text-xs font-bold text-white">En Route</span>
              <span className="shrink-0 text-red-400 text-xs">·</span>
              <span className="shrink-0 text-xs font-mono text-red-200">{otwHydrant.id}</span>
              <span className="min-w-0 truncate text-xs text-red-300">{otwHydrant.name}</span>
            </div>
            {/* Row 2: distance / duration + action buttons */}
            <div className="flex items-center gap-2">
              {otwMeta ? (
                <>
                  <span className="text-xs font-bold text-white">{formatDistance(otwMeta.distanceM)}</span>
                  <span className="text-red-400 text-xs">·</span>
                  <span className="text-xs font-bold text-emerald-300">
                    {formatDuration(otwMeta.durationS)}
                  </span>
                </>
              ) : userLocation ? (
                <span className="text-xs font-bold text-white">
                  {formatDistance(haversineM(userLocation.lat, userLocation.lng, otwHydrant.lat, otwHydrant.lng))}
                </span>
              ) : null}
              <div className="ml-auto flex items-center gap-1.5">
                <span className="h-3 w-px bg-white/20" />
                <button
                  title="Recenter to my location"
                  onClick={() => userLocation && controllerRef.current?.flyTo(userLocation.lat, userLocation.lng, 16)}
                  className="rounded-full bg-white/15 p-1.5 hover:bg-white/30"
                >
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round">
                    <circle cx="12" cy="12" r="3"/><line x1="12" y1="2" x2="12" y2="6"/><line x1="12" y1="18" x2="12" y2="22"/>
                    <line x1="2" y1="12" x2="6" y2="12"/><line x1="18" y1="12" x2="22" y2="12"/>
                  </svg>
                </button>
                <button
                  title="Show full route"
                  onClick={() => otwRoute && controllerRef.current?.fitRoute(otwRoute)}
                  className="rounded-full bg-white/15 p-1.5 hover:bg-white/30"
                >
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round">
                    <polyline points="5 9 2 12 5 15"/><polyline points="19 9 22 12 19 15"/>
                    <line x1="2" y1="12" x2="22" y2="12"/>
                  </svg>
                </button>
                <button
                  onClick={handleCancelOtw}
                  className="rounded-full bg-white/15 px-2.5 py-0.5 text-xs font-semibold text-white hover:bg-white/30"
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>

          {/* Tablet / Desktop (≥ sm): original single-row pill */}
          <div className="hidden sm:flex items-center gap-2.5 rounded-full bg-red-900/90 px-4 py-2 shadow-xl backdrop-blur-sm">
            <span className="h-2 w-2 animate-pulse rounded-full bg-red-400" />
            <span className="text-xs font-bold text-white">En Route</span>
            <span className="text-red-400 text-xs">·</span>
            <span className="text-xs font-mono text-red-200">{otwHydrant.id}</span>
            <span className="max-w-[120px] truncate text-xs text-red-300">{otwHydrant.name}</span>
            {otwMeta ? (
              <>
                <span className="text-red-400 text-xs">·</span>
                <span className="text-xs font-bold text-white">{formatDistance(otwMeta.distanceM)}</span>
                <span className="text-red-400 text-xs">·</span>
                <span className="text-xs font-bold text-emerald-300">
                  {formatDuration(otwMeta.durationS)}
                </span>
              </>
            ) : userLocation ? (
              <>
                <span className="text-red-400 text-xs">·</span>
                <span className="text-xs font-bold text-white">
                  {formatDistance(haversineM(userLocation.lat, userLocation.lng, otwHydrant.lat, otwHydrant.lng))}
                </span>
              </>
            ) : null}
            <span className="mx-1 h-3 w-px bg-white/20" />
            <button
              title="Recenter to my location"
              onClick={() => userLocation && controllerRef.current?.flyTo(userLocation.lat, userLocation.lng, 16)}
              className="rounded-full bg-white/15 p-1.5 hover:bg-white/30"
            >
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="3"/><line x1="12" y1="2" x2="12" y2="6"/><line x1="12" y1="18" x2="12" y2="22"/>
                <line x1="2" y1="12" x2="6" y2="12"/><line x1="18" y1="12" x2="22" y2="12"/>
              </svg>
            </button>
            <button
              title="Show full route"
              onClick={() => otwRoute && controllerRef.current?.fitRoute(otwRoute)}
              className="rounded-full bg-white/15 p-1.5 hover:bg-white/30"
            >
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round">
                <polyline points="5 9 2 12 5 15"/><polyline points="19 9 22 12 19 15"/>
                <line x1="2" y1="12" x2="22" y2="12"/>
              </svg>
            </button>
            <button
              onClick={handleCancelOtw}
              className="ml-0.5 rounded-full bg-white/15 px-2 py-0.5 text-xs font-semibold text-white hover:bg-white/30"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Connectivity toast — offline/weak signal, or a brief "back online" flash.
          Anchored bottom-center so it never covers the header, legend chips or
          OTW banner (it used to sit top-center and block those icons). */}
      {showConnectionToast && (connection === 'offline' || connection === 'weak') && (
        <div
          className="pointer-events-none absolute left-1/2 z-[2200] flex -translate-x-1/2 items-center gap-2.5 rounded-full bg-neutral-900/90 px-4 py-2 shadow-xl backdrop-blur-sm anim-fade-scale max-w-[min(440px,92vw)]"
          style={{ bottom: `calc(${isMobile ? '9rem' : '1.25rem'} + env(safe-area-inset-bottom, 0px))` }}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke={connection === 'offline' ? '#f87171' : '#fbbf24'} strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
            <path d="M1 1l22 22"/><path d="M16.72 11.06A10.94 10.94 0 0 1 19 12.55"/><path d="M5 12.55a10.94 10.94 0 0 1 5.17-2.39"/><path d="M10.71 5.05A16 16 0 0 1 22.58 9"/><path d="M1.42 9a15.91 15.91 0 0 1 4.7-2.88"/><path d="M8.53 16.11a6 6 0 0 1 6.95 0"/><line x1="12" y1="20" x2="12.01" y2="20"/>
          </svg>
          <span className="text-xs text-neutral-200 leading-snug">
            {connection === 'offline'
              ? 'No internet connection — showing saved hydrant locations from cache.'
              : 'Weak connection — updates may be slow. Saved hydrant locations still available.'}
          </span>
        </div>
      )}
      {showReconnected && (
        <div
          className="pointer-events-none absolute left-1/2 z-[2200] flex -translate-x-1/2 items-center gap-2.5 rounded-full bg-neutral-900/90 px-4 py-2 shadow-xl backdrop-blur-sm anim-fade-scale max-w-[min(440px,92vw)]"
          style={{ bottom: `calc(${isMobile ? '9rem' : '1.25rem'} + env(safe-area-inset-bottom, 0px))` }}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#4ade80" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
            <path d="M5 12.55a11 11 0 0 1 14.08 0"/><path d="M1.42 9a16 16 0 0 1 21.16 0"/><path d="M8.53 16.11a6 6 0 0 1 6.95 0"/><line x1="12" y1="20" x2="12.01" y2="20"/>
          </svg>
          <span className="text-xs text-neutral-200 leading-snug">Back online — data is syncing.</span>
        </div>
      )}

      {/* Geo-error toast */}
      {geoError && (
        <div className="pointer-events-auto absolute left-1/2 top-[4.25rem] z-[2100] flex -translate-x-1/2 items-center gap-2.5 rounded-full bg-neutral-900/90 px-4 py-2 shadow-xl backdrop-blur-sm anim-fade-scale max-w-[min(420px,90vw)]">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#f87171" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
            <circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>
          </svg>
          <span className="text-xs text-neutral-200 leading-snug">{geoError}</span>
          <button
            onClick={() => { setGeoError(null); if (geoErrorTimerRef.current) clearTimeout(geoErrorTimerRef.current); }}
            className="ml-1 shrink-0 rounded-full p-1 text-neutral-400 hover:bg-white/10 hover:text-white"
            aria-label="Dismiss"
          >
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={3} strokeLinecap="round">
              <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
            </svg>
          </button>
        </div>
      )}

      {/* Automatic hydrant claim notice, with Undo (release). */}
      {autoClaimNotice && (
        <div
          role="status"
          className="pointer-events-auto absolute left-1/2 z-[2100] flex -translate-x-1/2 flex-col gap-2 rounded-2xl bg-white/95 px-4 py-3 shadow-xl ring-1 ring-black/5 backdrop-blur-sm anim-fade-scale max-w-[min(420px,92vw)] dark:bg-neutral-900/90 dark:ring-white/10"
          style={{ top: isMobile ? `calc(${MOBILE_TOP_CONTROLS_BOTTOM} + 1rem + env(safe-area-inset-top, 0px))` : '5.25rem' }}
        >
          <div className="flex items-start gap-2.5">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#0284c7" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" className="mt-0.5 shrink-0">
              <path d="M20 6 9 17l-5-5"/>
            </svg>
            <span className="text-xs leading-snug text-neutral-700 dark:text-neutral-200">
              <span className="font-bold text-sky-700 dark:text-sky-400">{autoClaimNotice.name}</span>{' '}
              <span className="text-neutral-400">({autoClaimNotice.hydrantId})</span> was claimed for your response because you reached it.
            </span>
          </div>
          {autoClaimNotice.error && <p role="alert" className="text-xs text-red-600">{autoClaimNotice.error}</p>}
          <div className="flex justify-end gap-2">
            <button
              onClick={() => { if (autoClaimTimerRef.current) clearTimeout(autoClaimTimerRef.current); setAutoClaimNotice(null); }}
              className="rounded-full px-3 py-1.5 text-xs font-semibold text-neutral-500 hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-white/10"
            >
              OK
            </button>
            <button
              onClick={() => void handleUndoAutoClaim()}
              disabled={autoClaimNotice.undoing}
              className="rounded-full bg-neutral-800 px-3 py-1.5 text-xs font-bold text-white hover:bg-neutral-700 disabled:opacity-60 dark:bg-neutral-700 dark:hover:bg-neutral-600"
            >
              {autoClaimNotice.undoing ? 'Releasing…' : 'Undo'}
            </button>
          </div>
        </div>
      )}

      {/* Non-operational route confirmation toast */}
      {nonOperationalConfirm && (
        <div
          className="pointer-events-auto absolute left-1/2 z-[2100] flex -translate-x-1/2 flex-col gap-2 rounded-2xl bg-white/95 px-4 py-3 shadow-xl ring-1 ring-black/5 backdrop-blur-sm anim-fade-scale max-w-[min(420px,92vw)] dark:bg-neutral-900/90 dark:ring-white/10"
          style={{ top: isMobile ? `calc(${MOBILE_TOP_CONTROLS_BOTTOM} + 1rem + env(safe-area-inset-top, 0px))` : '5.25rem' }}
        >
          <div className="flex items-start gap-2.5">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke={STATUS_META[nonOperationalConfirm.status].color} strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" className="mt-0.5 shrink-0">
              <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z"/>
              <line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>
            </svg>
            <span className="text-xs text-neutral-700 leading-snug dark:text-neutral-200">
              <span className="font-bold" style={{ color: STATUS_META[nonOperationalConfirm.status].color }}>
                {nonOperationalConfirm.name}
              </span>{' '}
              is currently <span className="font-semibold">{STATUS_META[nonOperationalConfirm.status].legendLabel}</span>. Route to it anyway?
            </span>
          </div>
          <div className="flex justify-end gap-2">
            <button
              onClick={() => setNonOperationalConfirm(null)}
              className="rounded-full px-3 py-1.5 text-xs font-semibold text-neutral-500 hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-white/10"
            >
              Cancel
            </button>
            <button
              onClick={handleConfirmNonOperationalRoute}
              className="rounded-full bg-[#e0353b] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#c42d32]"
            >
              Route Anyway
            </button>
          </div>
        </div>
      )}

      {/* Live-data status pill */}
      {(loading || error) && (
        <div
          className="pointer-events-none absolute left-1/2 top-[5.25rem] z-[1200] -translate-x-1/2"
          style={isMobile ? { top: `calc(${MOBILE_TOP_CONTROLS_BOTTOM} + 0.5rem + env(safe-area-inset-top, 0px))` } : undefined}
        >
          <span className={`rounded-full px-3 py-1 text-xs font-semibold shadow-md ${
            error ? 'bg-[#e0353b] text-white' : 'bg-white/95 text-neutral-600 dark:bg-neutral-800/95 dark:text-neutral-300'
          }`}>
            {error ? `Couldn't load hydrants: ${error}` : 'Loading hydrants…'}
          </span>
        </div>
      )}

      {showReports && (
        <>
          <div className="pointer-events-auto absolute inset-0 z-[1400]" onClick={() => setShowReports(false)} />
          <ReportsPanel reports={reports} hydrants={hydrants} loading={reportsLoading || loading} onViewUser={handleViewUser} onClose={() => setShowReports(false)} />
        </>
      )}

      {showHydrantChecking && (
        <HydrantCheckingPanel
          sessions={checking.sessions}
          selectedSession={checking.selectedSession}
          onSelectSession={checking.setSelectedSessionId}
          checks={checking.checks}
          hydrants={hydrants}
          onSelectHydrant={handleSelectHydrant}
          onClose={() => setShowHydrantChecking(false)}
        />
      )}

      {selectedHydrant && (
        <HydrantInfoPanel
          hydrant={selectedHydrant}
          onClose={handleCloseAll}
          onOpenFullDetails={() => { setShowFullDetails(true); setShowEdit(false); setShowReport(false); }}
          onEdit={() => setShowEdit(true)}
          onReport={() => setShowReport(true)}
          onFlyTo={(lat, lng) => controllerRef.current?.flyTo(lat, lng, 17)}
          onRoute={handleRoute}
          onRouteDismiss={handleRouteDismiss}
          isOtw={otwHydrant?.id === selectedHydrant?.id}
          routeCalculating={otwHydrant?.id === selectedHydrant?.id && !otwMeta}
          straightLineDistanceM={userLocation ? haversineM(userLocation.lat, userLocation.lng, selectedHydrant.lat, selectedHydrant.lng) : null}
          roadDistanceM={otwHydrant?.id === selectedHydrant?.id ? otwMeta?.distanceM ?? null : null}
          scrollRef={panelScrollRef}
          checkingSession={checking.selectedSession}
          check={checking.checks.find(item => item.hydrantId === selectedHydrant.id) ?? null}
          onRecordCheck={status => handleHydrantCheck(selectedHydrant, status)}
        />
      )}

      {selectedHydrant && showFullDetails && (
        <FullDetailsPanel
          hydrant={selectedHydrant}
          onClose={handleCloseFullDetails}
          onViewUser={handleViewUser}
          onFlyTo={(lat, lng) => controllerRef.current?.flyTo(lat, lng, 17)}
          distanceM={userLocation ? haversineM(userLocation.lat, userLocation.lng, selectedHydrant.lat, selectedHydrant.lng) : null}
          isOtw={otwHydrant?.id === selectedHydrant?.id}
          linkedReports={reports.filter((r) => r.hydrantId === selectedHydrant.id)}
        />
      )}
      {selectedHydrant && showEdit && (
        <EditStatusPanel
          hydrant={selectedHydrant}
          onClose={handleCloseEdit}
          onOpenAccount={handleOpenAccount}
        />
      )}
      {selectedHydrant && showReport && (
        <DamageReportModal
          hydrant={selectedHydrant}
          onClose={handleCloseReport}
          onOpenAccount={handleOpenAccount}
        />
      )}

      {showAccount && (
        <AccountCenterModal onClose={() => setShowAccount(false)} />
      )}

      {addHydrantMode && pendingLocation && (
        <LocationPreviewPanel
          lat={pendingLocation.lat}
          lng={pendingLocation.lng}
          address={pendingLocation.address}
          onPinHydrant={() => setShowPinHydrant(true)}
          onDismiss={() => setPendingLocation(null)}
        />
      )}

      {showPinHydrant && (
        <PinHydrantModal
          onClose={() => { setShowPinHydrant(false); setPendingLocation(null); setAddHydrantMode(false); }}
          initialLat={pendingLocation?.lat}
          initialLng={pendingLocation?.lng}
          initialAddress={pendingLocation?.address}
        />
      )}

      {showOpsDashboard && (role === 'head' || role === 'admin') && (
        <OperationsDashboard
          hydrants={hydrants}
          reports={reports}
          role={role}
          onClose={() => setShowOpsDashboard(false)}
          onFindOnMap={(hydrantId) => {
            const target = hydrants.find((h) => h.id === hydrantId);
            if (!target) return;
            setShowOpsDashboard(false);
            handleSelectHydrant(target);
          }}
        />
      )}

      {showAdminDashboard && role === 'admin' && (
        <div className="anim-fade absolute inset-0 z-[6000] overflow-auto">
          <AdminDashboard onBack={() => setShowAdminDashboard(false)} />
        </div>
      )}

      {viewingUser && (
        <UserProfileModal
          user={viewingUser}
          onClose={() => setViewingUser(null)}
        />
      )}

      {deletedHydrant && (
        <>
          <div className="pointer-events-auto absolute inset-0 z-[5000] bg-black/35" onClick={() => setDeletedHydrant(null)} />
          <div className="pointer-events-none absolute inset-0 z-[5001] flex items-center justify-center">
            <div className="pointer-events-auto anim-fade-scale flex w-[320px] flex-col items-center gap-4 rounded-2xl bg-white px-8 py-8 shadow-2xl text-center dark:bg-neutral-900">
              <div className="flex h-14 w-14 items-center justify-center rounded-full bg-[#e0353b]/10 dark:bg-[#e0353b]/15">
                <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="text-[#e0353b] dark:text-[#e0353b]">
                  <polyline points="3 6 5 6 21 6"/>
                  <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>
                  <path d="M10 11v6"/><path d="M14 11v6"/>
                  <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>
                </svg>
              </div>
              <div>
                <p className="text-sm font-bold text-neutral-800 dark:text-neutral-100">Hydrant No Longer Exists</p>
                <p className="mt-1 text-[11px] text-neutral-500 leading-relaxed dark:text-neutral-400">
                  <span className="font-semibold text-neutral-700 dark:text-neutral-200">{deletedHydrant.id}</span> — {deletedHydrant.name}<br />
                  has been removed by an administrator.
                </p>
              </div>
              <button
                onClick={() => { setDeletedHydrant(null); if (deletedTimerRef.current) clearTimeout(deletedTimerRef.current); }}
                className="w-full rounded-lg bg-[#e0353b] py-2 text-xs font-bold text-white hover:bg-[#c42d32] active:bg-[#9e2428]"
              >
                Dismiss
              </button>
            </div>
          </div>
        </>
      )}
      <IncidentTrackingStatus />
    </div>
  );
}
