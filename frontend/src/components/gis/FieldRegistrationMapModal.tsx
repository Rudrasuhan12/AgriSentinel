import React, { useState, useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { 
  X, 
  Check, 
  Undo, 
  RefreshCw, 
  AlertCircle, 
  Compass, 
  Search, 
  Layers, 
  ShieldCheck, 
  AlertTriangle,
  CheckCircle2,
  Crosshair,
  Trash2
} from 'lucide-react';
import { api } from '../../api/client';
import { AdministrativeHierarchySelector } from './AdministrativeHierarchySelector';
import { PattaUploadSection, ExtractedPattaData } from './PattaUploadSection';

interface FieldRegistrationMapModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
  defaultDistrict?: string;
}

interface GpsLookupResult {
  matched: boolean;
  snapped: boolean;
  source: 'postgis_cadastral' | 'reverse_geocode';
  state?: string;
  district?: string | null;
  tahasil?: string | null;
  mouza?: string | null;
  khata_no?: string | null;
  plot_no?: string | null;
  owner_name?: string | null;
  kisam?: string | null;
  crop_variety?: string | null;
  area_acres?: number | null;
  calculated_area_acres?: number | null;
  boundary_geojson?: {
    type: string;
    coordinates: any;
  } | null;
  surrounding_parcels?: {
    plot_number: string;
    khata_number: string;
    recorded_area_acres: number;
    geometry: {
      type: string;
      coordinates: any;
    };
  }[];
  centroid?: [number, number] | null;
  bbox?: [number, number, number, number] | null;
  verification_status?: string | null;
  source_reference?: string | null;
  message?: string | null;
}

interface CadastralLookupResult {
  success: boolean;
  parcel?: {
    id: string;
    khata_number: string;
    plot_number: string;
    state: string;
    district: string;
    tahasil: string;
    village: string;
    mouza?: string;
    recorded_area_acres: number;
    calculated_area_acres: number;
    geometry: {
      type: string;
      coordinates: any;
    };
    crs?: string;
    centroid?: [number, number];
    bbox: [number, number, number, number];
    source: string;
    source_reference?: string;
    verification_status: string;
  };
  surrounding_parcels?: {
    plot_number: string;
    khata_number: string;
    recorded_area_acres: number;
    geometry: {
      type: string;
      coordinates: any;
    };
  }[];
  multiple_matches?: boolean;
  matches?: {
    khata_number: string;
    plot_number: string;
    recorded_area_acres: number;
    village: string;
  }[];
  message: string;
  fallback_allowed?: boolean;
}

export const FieldRegistrationMapModal: React.FC<FieldRegistrationMapModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
  defaultDistrict = 'Cuttack',
}) => {
  // Form selections
  const [state] = useState('Odisha');
  const [district, setDistrict] = useState(defaultDistrict);
  const [subDistrict, setSubDistrict] = useState('Baranga');
  const [village, setVillage] = useState('Mundali');
  const [khataNumber, setKhataNumber] = useState('');
  const [plotNumber, setPlotNumber] = useState('');
  const [crop, setCrop] = useState('Paddy (Swarna MTU)');
  const [enteredArea, setEnteredArea] = useState('');
  const areaManuallyEditedRef = useRef(false);

  // Cadastral Search & Geometry state
  const [lookupLoading, setLookupLoading] = useState(false);
  const [lookupStatus, setLookupStatus] = useState<'idle' | 'searching' | 'found' | 'not_found' | 'multiple' | 'error'>('idle');
  const [lookupMessage, setLookupMessage] = useState<string | null>(null);
  const [gpsLoading, setGpsLoading] = useState(false);
  const [gpsBanner, setGpsBanner] = useState<{
    type: 'matched' | 'unmatched' | 'coarse' | 'error';
    text: string;
    coordsLabel?: string;
  } | null>(null);
  const [placeQuery, setPlaceQuery] = useState('');
  const [placeSearching, setPlaceSearching] = useState(false);
  const [placeResults, setPlaceResults] = useState<{ display_name: string; lat: number; lon: number }[]>([]);
  const [placeNotFound, setPlaceNotFound] = useState(false);
  const [manualLat, setManualLat] = useState('');
  const [manualLon, setManualLon] = useState('');
  const [officialRecordedArea, setOfficialRecordedArea] = useState<number | null>(null);
  const [cadastralSource, setCadastralSource] = useState<string>(
    'Farmer Digitized Boundary (Awaiting Official Cadastral Survey Verification)'
  );
  const [isOfficialCadastral, setIsOfficialCadastral] = useState<boolean>(false);

  // Spatial Drawing & Area Calculation
  const [polygonCoords, setPolygonCoords] = useState<[number, number][]>([]);
  const polygonCoordsRef = useRef<[number, number][]>([]);
  const [calculatedAreaAcres, setCalculatedAreaAcres] = useState<number>(0);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Map Basemap layer toggle
  const [activeBasemap, setActiveBasemap] = useState<'satellite' | 'streets'>('satellite');

  // Leaflet refs
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapInstanceRef = useRef<L.Map | null>(null);
  const satelliteLayerRef = useRef<L.TileLayer | null>(null);
  const streetsLayerRef = useRef<L.TileLayer | null>(null);
  const labelsLayerRef = useRef<L.TileLayer | null>(null);
  const drawnPolygonRef = useRef<L.Polygon | null>(null);
  const surroundingGroupRef = useRef<L.FeatureGroup | null>(null);
  const markersRef = useRef<L.Marker[]>([]);
  const centroidMarkerRef = useRef<L.Marker | null>(null);
  const gpsMarkerRef = useRef<L.Marker | null>(null);
  const gpsAccuracyCircleRef = useRef<L.Circle | null>(null);

  // 1. Initialize Leaflet Map
  useEffect(() => {
    if (!isOpen) return;

    const timer = setTimeout(() => {
      if (!mapContainerRef.current) return;

      const center: L.LatLngExpression = [20.4630, 85.8835]; // Cuttack agricultural basin
      const map = L.map(mapContainerRef.current, {
        center,
        zoom: 15,
        attributionControl: false,
      });

      mapInstanceRef.current = map;

      // Basemap 1: High-res Esri Satellite Basemap
      const satLayer = L.tileLayer(
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
        { maxZoom: 19 }
      ).addTo(map);
      satelliteLayerRef.current = satLayer;

      // Basemap 2: OpenStreetMap streets
      const streetsLayer = L.tileLayer(
        'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
        { maxZoom: 19 }
      );
      streetsLayerRef.current = streetsLayer;

      // Labels & Boundaries Layer
      const labelsLayer = L.tileLayer(
        'https://services.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
        { maxZoom: 19, opacity: 0.8 }
      ).addTo(map);
      labelsLayerRef.current = labelsLayer;

      // Surrounding parcels feature group
      const surrGroup = L.featureGroup().addTo(map);
      surroundingGroupRef.current = surrGroup;

      // Click event to place numbered corner vertices manually
      map.on('click', (e: L.LeafletMouseEvent) => {
        const lat = Number(e.latlng.lat.toFixed(6));
        const lng = Number(e.latlng.lng.toFixed(6));
        const next = [...polygonCoordsRef.current, [lat, lng] as [number, number]];
        polygonCoordsRef.current = next;
        setPolygonCoords(next);
        updateMapDrawings(next, map);
      });
    }, 150);

    return () => {
      clearTimeout(timer);
      if (mapInstanceRef.current) {
        mapInstanceRef.current.remove();
        mapInstanceRef.current = null;
      }
      markersRef.current = [];
      drawnPolygonRef.current = null;
      centroidMarkerRef.current = null;
      surroundingGroupRef.current = null;
      gpsMarkerRef.current = null;
      gpsAccuracyCircleRef.current = null;
    };
  }, [isOpen]);

  // Toggle between Satellite and Streets
  const toggleBasemap = () => {
    if (!mapInstanceRef.current || !satelliteLayerRef.current || !streetsLayerRef.current) return;
    const map = mapInstanceRef.current;

    if (activeBasemap === 'satellite') {
      map.removeLayer(satelliteLayerRef.current);
      streetsLayerRef.current.addTo(map);
      setActiveBasemap('streets');
    } else {
      map.removeLayer(streetsLayerRef.current);
      satelliteLayerRef.current.addTo(map);
      setActiveBasemap('satellite');
    }
  };

  // Extract outer ring [lat, lon][] from GeoJSON Polygon or MultiPolygon
  const extractOuterRing = (geometry: { type: string; coordinates: any }): [number, number][] => {
    if (!geometry || !geometry.coordinates) return [];
    const ring =
      geometry.type === 'MultiPolygon'
        ? geometry.coordinates[0]?.[0] || []
        : geometry.coordinates[0] || [];
    return ring.map((pt: number[]) => [pt[1], pt[0]] as [number, number]);
  };

  // Clear existing polygon/centroid/surrounding overlays (without removing GPS pin/accuracy circle)
  const clearParcelOverlays = (map: L.Map) => {
    markersRef.current.forEach((m) => map.removeLayer(m));
    markersRef.current = [];
    if (centroidMarkerRef.current) {
      map.removeLayer(centroidMarkerRef.current);
      centroidMarkerRef.current = null;
    }
    if (drawnPolygonRef.current) {
      map.removeLayer(drawnPolygonRef.current);
      drawnPolygonRef.current = null;
    }
    if (surroundingGroupRef.current) {
      surroundingGroupRef.current.clearLayers();
    }
  };

  // Render resolved cadastral parcel polygon, centroid, vertices & surrounding parcels
  const renderResolvedCadastralOnMap = (params: {
    geometry: { type: string; coordinates: any };
    plot_number: string;
    khata_number: string;
    district: string;
    tahasil: string;
    mouza: string;
    recorded_area_acres: number;
    source: string;
    verification_status: string;
    centroid?: [number, number] | null;
    bbox?: [number, number, number, number] | null;
    suppressPopup?: boolean;
    surrounding_parcels?: {
      plot_number: string;
      khata_number: string;
      recorded_area_acres: number;
      geometry: { type: string; coordinates: any };
    }[];
  }) => {
    const leafletCoords = extractOuterRing(params.geometry);
    if (leafletCoords.length < 3) return;

    // Remove closing coordinate if equal to start point
    const first = leafletCoords[0];
    const last = leafletCoords[leafletCoords.length - 1];
    const distinctCoords =
      first[0] === last[0] && first[1] === last[1] ? leafletCoords.slice(0, -1) : leafletCoords;
    polygonCoordsRef.current = distinctCoords;
    setPolygonCoords(distinctCoords);

    const areaM2 = computeGeodesicPolygonArea(distinctCoords);
    const acres = Number((areaM2 * 0.000247105).toFixed(2));
    setCalculatedAreaAcres(acres);

    const map = mapInstanceRef.current;
    if (!map) return;

    clearParcelOverlays(map);

    // 1. Render Surrounding Cadastral Parcels with subtle dashed lines
    if (params.surrounding_parcels && surroundingGroupRef.current) {
      params.surrounding_parcels.forEach((surr) => {
        const surrCoords = extractOuterRing(surr.geometry);
        if (surrCoords.length < 3) return;
        const surrPoly = L.polygon(surrCoords, {
          color: '#94A3B8',
          weight: 1.5,
          dashArray: '4, 4',
          fillColor: '#64748B',
          fillOpacity: 0.1,
        });
        surrPoly.bindTooltip(`Plot #${surr.plot_number} (${surr.recorded_area_acres} Ac)`, {
          direction: 'center',
          className: 'font-mono text-[10px]',
        });
        surroundingGroupRef.current?.addLayer(surrPoly);
      });
    }

    // 2. Render Main Target Parcel in Bright Emerald Green
    const targetPoly = L.polygon(leafletCoords, {
      color: '#00E676',
      fillColor: '#008C45',
      fillOpacity: 0.35,
      weight: 3,
    }).addTo(map);

    // 3. Add Centroid Marker at the polygon centroid
    const centroidLatLng: [number, number] = params.centroid
      ? [params.centroid[0], params.centroid[1]]
      : [targetPoly.getBounds().getCenter().lat, targetPoly.getBounds().getCenter().lng];

    const centroidIcon = L.divIcon({
      className: 'custom-centroid-marker',
      html: `<div style="
        background: #008C45;
        color: #FFFFFF;
        border: 2px solid #FFFFFF;
        border-radius: 50%;
        width: 28px;
        height: 28px;
        display: flex;
        align-items: center;
        justify-content: center;
        box-shadow: 0 2px 6px rgba(0,0,0,0.4);
        font-size: 13px;
        line-height: 1;
      ">📍</div>`,
      iconSize: [28, 28],
      iconAnchor: [14, 14],
    });

    const centroidMarker = L.marker(centroidLatLng as L.LatLngExpression, { icon: centroidIcon }).addTo(map);
    centroidMarker.bindTooltip(`Plot #${params.plot_number} Centroid`, {
      direction: 'top',
      offset: [0, -12],
      className: 'font-semibold text-xs',
    });
    centroidMarkerRef.current = centroidMarker;

    // 4. Draw vertex circle markers on boundary corners
    distinctCoords.forEach((pt, index) => {
      const vMarker = L.circleMarker(pt, {
        radius: 5,
        color: '#008C45',
        fillColor: '#FFFFFF',
        fillOpacity: 1,
        weight: 2,
      }).addTo(map);
      vMarker.bindTooltip(`Vertex ${index + 1}: [${pt[0].toFixed(5)}, ${pt[1].toFixed(5)}]`, {
        direction: 'top',
        className: 'font-mono text-[10px]',
      });
      markersRef.current.push(vMarker as any);
    });

    // 5. Detailed parcel popup with CRS and administrative identifiers
    targetPoly.bindPopup(`
      <div style="font-family: sans-serif; font-size: 12px; line-height: 1.5; color: #172B22; min-width: 220px;">
        <div style="font-weight: bold; color: #008C45; font-size: 13px; margin-bottom: 4px; border-bottom: 1px solid #E2E8F0; padding-bottom: 4px;">
          Plot #${params.plot_number} (Khata: ${params.khata_number})
        </div>
        <div><strong>District:</strong> ${params.district}</div>
        <div><strong>Tahasil:</strong> ${params.tahasil}</div>
        <div><strong>Revenue Mouza:</strong> ${params.mouza}</div>
        <div><strong>Recorded Area:</strong> ${params.recorded_area_acres} Acres</div>
        <div><strong>Calculated Geodesic Area:</strong> ${acres} Acres</div>
        <div><strong>CRS:</strong> EPSG:4326</div>
        <div><strong>Source:</strong> ${params.source}</div>
        <div style="margin-top: 6px; padding: 2px 6px; background: #E6F4EA; color: #137333; border-radius: 4px; font-weight: 600; display: inline-block;">
          ✓ ${params.verification_status}
        </div>
      </div>
    `);

    drawnPolygonRef.current = targetPoly;

    // 6. Zoom directly to parcel bounding box with comfortable padding
    if (params.bbox && params.bbox.length === 4) {
      const [minLon, minLat, maxLon, maxLat] = params.bbox;
      const bounds = L.latLngBounds([minLat, minLon], [maxLat, maxLon]);
      map.fitBounds(bounds, { padding: [50, 50], maxZoom: 18 });
    } else {
      map.fitBounds(targetPoly.getBounds(), { padding: [50, 50], maxZoom: 18 });
    }

    if (!params.suppressPopup) {
      targetPoly.openPopup();
    }
  };

  // Reverse-Parcel GPS Lookup (KYL-Odisha workflow)
  const performGpsParcelLookup = async (lat: number, lon: number, accuracyMeters?: number) => {
    setError(null);
    setLookupMessage(null);
    setGpsLoading(true);
    setLookupStatus('searching');

    const accLabel =
      accuracyMeters !== undefined
        ? accuracyMeters >= 1000
          ? ` (±${(accuracyMeters / 1000).toFixed(1)} km IP/network)`
          : ` (±${Math.round(accuracyMeters)}m)`
        : '';
    const coordsLabel = `${lat.toFixed(6)}, ${lon.toFixed(6)}${accLabel}`;
    const isCoarseNetworkFix = accuracyMeters !== undefined && accuracyMeters > 500;

    try {
      const res = await api.get<GpsLookupResult>(
        `/api/cadastral/by-gps?lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lon)}`
      );

      if (res.matched && res.boundary_geojson) {
        if (res.district) setDistrict(res.district);
        if (res.tahasil) setSubDistrict(res.tahasil);
        if (res.mouza) setVillage(res.mouza);
        if (res.khata_no) setKhataNumber(res.khata_no);
        if (res.plot_no) setPlotNumber(res.plot_no);
        if (res.crop_variety) setCrop(res.crop_variety);

        const recArea = res.area_acres ?? res.calculated_area_acres ?? 0;
        if (recArea > 0) {
          areaManuallyEditedRef.current = false;
          setEnteredArea(recArea.toString());
          setOfficialRecordedArea(recArea);
        }

        const isOfficial = res.verification_status === 'OFFICIAL_CADASTRAL';
        const sourceLabel = isOfficial
          ? res.snapped
            ? 'Odisha Bhulekh GPS Match (Snapped within 10m of boundary)'
            : 'Odisha Bhulekh GPS Cadastral Match (PostGIS ST_Contains)'
          : 'Farmer GPS Demarcation (Saved in PostGIS)';
        setCadastralSource(sourceLabel);
        setIsOfficialCadastral(isOfficial);
        setLookupStatus('found');
        const msg =
          res.message ||
          `Matched Plot #${res.plot_no} (Khata ${res.khata_no}) in ${res.mouza}, ${res.tahasil}.`;
        setLookupMessage(msg);
        setGpsBanner(
          isCoarseNetworkFix
            ? {
                type: 'coarse',
                text: 'Browser returned a coarse PC/IP location rather than real GPS. Turn on Windows Location Services or use "Jump pin" on the map if this is not your field.',
                coordsLabel,
              }
            : { type: 'matched', text: msg, coordsLabel }
        );

        renderResolvedCadastralOnMap({
          geometry: res.boundary_geojson,
          plot_number: res.plot_no || '',
          khata_number: res.khata_no || '',
          district: res.district || '',
          tahasil: res.tahasil || '',
          mouza: res.mouza || '',
          recorded_area_acres: recArea,
          source: sourceLabel,
          verification_status: res.verification_status || 'OFFICIAL_CADASTRAL',
          centroid: res.centroid,
          bbox: res.bbox,
          suppressPopup: isCoarseNetworkFix,
          surrounding_parcels: res.surrounding_parcels,
        });
      } else {
        // Fallback: Reverse-geocode administrative hierarchy only
        if (res.district) setDistrict(res.district);
        if (res.tahasil) setSubDistrict(res.tahasil);
        if (res.mouza) setVillage(res.mouza);

        // If switching away from a previously auto-loaded official plot, clear stale official geometry
        if (isOfficialCadastral && mapInstanceRef.current) {
          clearParcelOverlays(mapInstanceRef.current);
          polygonCoordsRef.current = [];
          setPolygonCoords([]);
          setCalculatedAreaAcres(0);
          setOfficialRecordedArea(null);
        }

        setIsOfficialCadastral(false);
        setCadastralSource('Farmer GPS Demarcation (Awaiting Official Cadastral Survey Verification)');
        setLookupStatus('idle');
        setGpsBanner({
          type: isCoarseNetworkFix ? 'coarse' : 'unmatched',
          text: isCoarseNetworkFix
            ? 'Approximate PC/IP network location detected (browser has no hardware GPS). Use the Search box on the map or drag the blue pin to your exact field, then tap 4 corners.'
            : res.message ||
              'Location pinned! Tap 4 corner points around your field on the satellite map (or enter Khata/Plot manually).',
          coordsLabel,
        });
      }
    } catch (err: any) {
      setLookupStatus('error');
      setGpsBanner({
        type: 'error',
        text: err.message || 'Reverse-parcel GPS lookup failed. You can still tap 3+ vertices manually on the map.',
        coordsLabel,
      });
    } finally {
      setGpsLoading(false);
    }
  };

  // Drop or move draggable location pin and run reverse-parcel lookup
  const dropAndLookupPin = (lat: number, lon: number, accuracy?: number, targetZoom?: number) => {
    const cleanLat = Number(lat.toFixed(6));
    const cleanLon = Number(lon.toFixed(6));
    setManualLat(cleanLat.toFixed(6));
    setManualLon(cleanLon.toFixed(6));
    const effAccuracy = accuracy ?? 15;
    const isCoarse = accuracy !== undefined && accuracy > 500;
    const zoomLevel = targetZoom ?? (accuracy && accuracy > 5000 ? 13 : isCoarse ? 15 : 18);

    if (mapInstanceRef.current) {
      const map = mapInstanceRef.current;
      map.flyTo([cleanLat, cleanLon], zoomLevel, { duration: 0.9 });

      if (gpsAccuracyCircleRef.current) {
        map.removeLayer(gpsAccuracyCircleRef.current);
        gpsAccuracyCircleRef.current = null;
      }
      if (gpsMarkerRef.current) {
        map.removeLayer(gpsMarkerRef.current);
        gpsMarkerRef.current = null;
      }

      // Cap huge desktop IP circles visually so they don't obscure the entire state map
      const visualRadius = isCoarse ? 250 : Math.max(effAccuracy, 5);
      const accuracyCircle = L.circle([cleanLat, cleanLon], {
        radius: visualRadius,
        color: isCoarse ? '#D97706' : '#2563EB',
        fillColor: isCoarse ? '#F59E0B' : '#3B82F6',
        fillOpacity: 0.14,
        weight: 1.5,
        dashArray: '4, 4',
        interactive: false,
      }).addTo(map);
      gpsAccuracyCircleRef.current = accuracyCircle;

      const gpsPinIcon = L.divIcon({
        className: 'custom-gps-pin-marker',
        html: `<div style="
          position: relative;
          width: 24px;
          height: 24px;
          display: flex;
          align-items: center;
          justify-content: center;
        ">
          <div style="
            width: 18px;
            height: 18px;
            border-radius: 50%;
            background: ${isCoarse ? '#D97706' : '#2563EB'};
            border: 3px solid #FFFFFF;
            box-shadow: 0 2px 8px rgba(37, 99, 235, 0.75);
            cursor: grab;
          "></div>
        </div>`,
        iconSize: [24, 24],
        iconAnchor: [12, 12],
      });

      const gpsMarker = L.marker([cleanLat, cleanLon], {
        draggable: true,
        icon: gpsPinIcon,
        zIndexOffset: 1000,
      }).addTo(map);

      const accText =
        accuracy !== undefined
          ? accuracy >= 1000
            ? `±${(accuracy / 1000).toFixed(1)} km IP estimate`
            : `±${Math.round(accuracy)} m`
          : 'Pinned manually';

      gpsMarker.bindPopup(
        `<div style="font-family: monospace; font-size: 11px; line-height: 1.4;">
          <strong>${isCoarse ? 'Coarse Network Location' : 'Your Location Pin'} (${accText})</strong><br/>
          Lat: ${cleanLat.toFixed(6)}, Lon: ${cleanLon.toFixed(6)}<br/>
          <span style="color:#2563EB;">Drag pin to your exact field</span>
        </div>`
      );

      gpsMarker.on('dragend', () => {
        const nextPos = gpsMarker.getLatLng();
        const dLat = Number(nextPos.lat.toFixed(6));
        const dLon = Number(nextPos.lng.toFixed(6));
        setManualLat(dLat.toFixed(6));
        setManualLon(dLon.toFixed(6));
        if (gpsAccuracyCircleRef.current) {
          gpsAccuracyCircleRef.current.setLatLng([dLat, dLon]);
          gpsAccuracyCircleRef.current.setRadius(15);
          gpsAccuracyCircleRef.current.setStyle({ color: '#2563EB', fillColor: '#3B82F6' });
        }
        gpsMarker.setPopupContent(
          `<div style="font-family: monospace; font-size: 11px; line-height: 1.4;">
            <strong>Pinned Field Location</strong><br/>
            Lat: ${dLat.toFixed(6)}, Lon: ${dLon.toFixed(6)}<br/>
            <span style="color:#2563EB;">Re-running KYL cadastral lookup...</span>
          </div>`
        );
        performGpsParcelLookup(dLat, dLon);
      });

      gpsMarkerRef.current = gpsMarker;
    }

    performGpsParcelLookup(cleanLat, cleanLon, accuracy);
  };

  // Parse decimal ("20.2588, 85.7884" / "20.2588 85.7884"), DMS ("28°33'54.4\"N 77°13'04.1\"E"),
  // DDM ("28°33.9'N 77°13.06'E"), cardinal decimal ("28.5651° N, 77.2178° E"), or Maps URLs
  const parseCoordinateInput = (input: string): { lat: number; lon: number } | null => {
    const text = input.trim();
    if (!text) return null;

    // 1. Google Maps URL "@lat,lon" or "q=lat,lon"
    const urlMatch = text.match(/(?:@|[?&](?:q|ll|query)=)(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/i);
    if (urlMatch) {
      const lat = parseFloat(urlMatch[1]);
      const lon = parseFloat(urlMatch[2]);
      if (lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180) return { lat, lon };
    }

    // 2. DMS / DDM pairs e.g. 28°33'54.4"N 77°13'04.1"E
    const dmsPartRegex = /(\d{1,3})\s*[°º]\s*(\d{1,2}(?:\.\d+)?)\s*(?:['′’]\s*(\d{1,2}(?:\.\d+)?)\s*(?:["″”])?)?\s*([NSEW])/gi;
    const dmsMatches = Array.from(text.matchAll(dmsPartRegex));
    if (dmsMatches.length === 2) {
      const toDec = (m: RegExpMatchArray) => {
        const deg = parseFloat(m[1]);
        const min = parseFloat(m[2] || '0');
        const sec = parseFloat(m[3] || '0');
        const hem = m[4].toUpperCase();
        if (min >= 60 || sec >= 60) return NaN;
        let val = deg + min / 60 + sec / 3600;
        if (hem === 'S' || hem === 'W') val = -val;
        return val;
      };
      const firstIsLon = dmsMatches[0][4].toUpperCase() === 'E' || dmsMatches[0][4].toUpperCase() === 'W';
      const latVal = toDec(firstIsLon ? dmsMatches[1] : dmsMatches[0]);
      const lonVal = toDec(firstIsLon ? dmsMatches[0] : dmsMatches[1]);
      if (
        !Number.isNaN(latVal) &&
        !Number.isNaN(lonVal) &&
        latVal >= -90 &&
        latVal <= 90 &&
        lonVal >= -180 &&
        lonVal <= 180
      ) {
        return { lat: latVal, lon: lonVal };
      }
    }

    // 3. Decimal degrees with hemisphere/degree symbol e.g. "28.5651° N, 77.2178° E"
    const decHemRegex = /^\s*(-?\d+(?:\.\d+)?)\s*°?\s*([NS])?\s*[,;\s]+\s*(-?\d+(?:\.\d+)?)\s*°?\s*([EW])?\s*$/i;
    const decMatch = text.match(decHemRegex);
    if (decMatch) {
      let lat = parseFloat(decMatch[1]);
      let lon = parseFloat(decMatch[3]);
      if (decMatch[2]?.toUpperCase() === 'S') lat = -Math.abs(lat);
      if (decMatch[4]?.toUpperCase() === 'W') lon = -Math.abs(lon);
      if (lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180) {
        return { lat, lon };
      }
    }

    return null;
  };

  // Go directly to exact manual latitude & longitude inputs (supports decimal or full DMS string)
  const handleManualLatLonJump = () => {
    setError(null);
    const combined = parseCoordinateInput(`${manualLat} ${manualLon}`) || parseCoordinateInput(manualLat);
    if (!combined) {
      setError('Enter valid Latitude (-90 to 90) & Longitude (-180 to 180), e.g. 20.2588, 85.7884 or 28°33\'54.4"N 77°13\'04.1"E.');
      return;
    }
    setPlaceResults([]);
    setPlaceNotFound(false);
    dropAndLookupPin(combined.lat, combined.lon, undefined, 18);
  };

  // Search village/landmark or exact coordinates (decimal or DMS) directly on the map
  const handlePlaceSearch = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const raw = placeQuery.trim();
    if (!raw) return;

    setPlaceNotFound(false);
    setError(null);

    const parsed = parseCoordinateInput(raw);
    if (parsed) {
      setPlaceResults([]);
      dropAndLookupPin(parsed.lat, parsed.lon, undefined, 18);
      return;
    }

    setPlaceSearching(true);
    try {
      const results = await api.get<{ display_name: string; lat: number; lon: number }[]>(
        `/api/cadastral/search-place?q=${encodeURIComponent(raw)}`
      );
      setPlaceResults(results);
      if (results.length === 0) {
        setPlaceNotFound(true);
      } else if (results.length === 1) {
        setPlaceResults([]);
        dropAndLookupPin(results[0].lat, results[0].lon, undefined, 18);
      }
    } catch (err) {
      console.error('Place search failed:', err);
      setPlaceNotFound(true);
    } finally {
      setPlaceSearching(false);
    }
  };

  // Locate Farmer's Live GPS Position without dual-call race conditions:
  // 1. Query standard OS/Wi-Fi geolocation with 60s cache tolerance so Windows laptops don't
  //    drop back to a ±100 km IP estimate when Wi-Fi scanning is throttled.
  // 2. If the first response is a coarse IP estimate (> 2000m), hold briefly (up to 4s) via
  //    watchPosition for a genuine Wi-Fi / GNSS fix before falling back.
  const handleLocateGPS = () => {
    if (!navigator.geolocation) {
      setError('Geolocation is not supported by your browser.');
      return;
    }

    setError(null);
    setGpsLoading(true);
    setPlaceResults([]);

    const refineWithGnssIfMobile = (initialAcc: number) => {
      if (initialAcc <= 50) return;
      navigator.geolocation.getCurrentPosition(
        (gnssPos) => {
          const gAcc = gnssPos.coords.accuracy ?? Infinity;
          // Only upgrade if GNSS gives a genuine field-level improvement (< 200m and >2x tighter)
          if (gAcc < 200 && gAcc < initialAcc * 0.5) {
            dropAndLookupPin(gnssPos.coords.latitude, gnssPos.coords.longitude, gnssPos.coords.accuracy);
          }
        },
        () => {},
        { enableHighAccuracy: true, timeout: 7000, maximumAge: 30000 }
      );
    };

    const waitForTighterFix = (coarseFallback: GeolocationPosition | null) => {
      let bestPos: GeolocationPosition | null = coarseFallback;
      let done = false;
      let watchId: number | null = null;
      let timerId: ReturnType<typeof setTimeout> | null = null;

      const finish = () => {
        if (done) return;
        done = true;
        if (watchId !== null) navigator.geolocation.clearWatch(watchId);
        if (timerId !== null) clearTimeout(timerId);

        if (bestPos) {
          dropAndLookupPin(bestPos.coords.latitude, bestPos.coords.longitude, bestPos.coords.accuracy);
        } else {
          setGpsLoading(false);
          setGpsBanner({
            type: 'error',
            text: 'Could not acquire GPS fix. Turn on Windows Location Services or use "Jump pin" on the map.',
          });
        }
      };

      watchId = navigator.geolocation.watchPosition(
        (pos) => {
          const acc = pos.coords.accuracy ?? Infinity;
          if (!bestPos || acc < (bestPos.coords.accuracy ?? Infinity)) {
            bestPos = pos;
          }
          if (acc <= 2000) {
            finish();
          }
        },
        () => {
          finish();
        },
        { enableHighAccuracy: true, timeout: 6000, maximumAge: 60000 }
      );

      timerId = setTimeout(finish, 4000);
    };

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const acc = pos.coords.accuracy ?? Infinity;
        if (acc <= 2000) {
          dropAndLookupPin(pos.coords.latitude, pos.coords.longitude, pos.coords.accuracy);
          refineWithGnssIfMobile(acc);
        } else {
          // Hold coarse ±100km IP fix up to 4s while Wi-Fi / GNSS warms up
          waitForTighterFix(pos);
        }
      },
      () => {
        waitForTighterFix(null);
      },
      { enableHighAccuracy: false, timeout: 8000, maximumAge: 60000 }
    );
  };

  // Undo Last Vertex
  const handleUndoVertex = () => {
    if (polygonCoordsRef.current.length === 0) return;
    const next = polygonCoordsRef.current.slice(0, -1);
    polygonCoordsRef.current = next;
    setPolygonCoords(next);
    if (mapInstanceRef.current) {
      updateMapDrawings(next, mapInstanceRef.current);
    }
  };

  // 2. Cadastral Spatial Lookup Function
  const handleCadastralLookup = async (overrideParams?: {
    district?: string;
    tahasil?: string;
    village?: string;
    khata_number?: string;
    plot_number?: string;
  }) => {
    setError(null);
    setLookupMessage(null);
    setGpsBanner(null);

    const targetPlot = (overrideParams?.plot_number !== undefined ? overrideParams.plot_number : plotNumber).trim();
    const targetKhata = (overrideParams?.khata_number !== undefined ? overrideParams.khata_number : khataNumber).trim();
    const targetDistrict = (overrideParams?.district !== undefined ? overrideParams.district : district).trim();
    const targetTahasil = (overrideParams?.tahasil !== undefined ? overrideParams.tahasil : subDistrict).trim();
    const targetVillage = (overrideParams?.village !== undefined ? overrideParams.village : village).trim();

    // 1. Strict validation of all administrative and land record identifiers
    if (!targetDistrict) {
      setError('Please select or specify District.');
      return;
    }
    if (!targetTahasil) {
      setError('Please select or specify Tahasil / Sub-District.');
      return;
    }
    if (!targetVillage) {
      setError('Please select or specify Revenue Mouza / Village.');
      return;
    }
    if (!targetKhata) {
      setError('Please provide Bhulekh Khata Number.');
      return;
    }
    if (!targetPlot) {
      setError('Please provide Plot / Dag Number for cadastral resolution.');
      return;
    }

    try {
      setLookupLoading(true);
      setLookupStatus('searching');

      const response = await api.post<CadastralLookupResult>('/api/cadastral/lookup', {
        state,
        district: targetDistrict,
        tahasil: targetTahasil,
        village: targetVillage,
        khata_number: targetKhata,
        plot_number: targetPlot,
      });

      if (response.success && response.parcel && response.parcel.geometry) {
        setLookupStatus('found');
        setLookupMessage(response.message);
        setOfficialRecordedArea(response.parcel.recorded_area_acres);
        setCadastralSource(response.parcel.source);
        setIsOfficialCadastral(true);
        setEnteredArea(response.parcel.recorded_area_acres.toString());

        renderResolvedCadastralOnMap({
          geometry: response.parcel.geometry,
          plot_number: response.parcel.plot_number,
          khata_number: response.parcel.khata_number,
          district: response.parcel.district,
          tahasil: response.parcel.tahasil,
          mouza: response.parcel.mouza || response.parcel.village,
          recorded_area_acres: response.parcel.recorded_area_acres,
          source: response.parcel.source,
          verification_status: response.parcel.verification_status,
          centroid: response.parcel.centroid,
          bbox: response.parcel.bbox,
          surrounding_parcels: response.surrounding_parcels,
        });
      } else if (response.multiple_matches) {
        setLookupStatus('multiple');
        setLookupMessage(response.message);
      } else {
        setLookupStatus('not_found');
        setLookupMessage(
          response.message ||
          'Parcel geometry could not be retrieved. Please verify the land identifiers or delineate the boundary manually.'
        );
        setIsOfficialCadastral(false);
        setCadastralSource('Farmer Digitized Boundary (Awaiting Official Cadastral Survey Verification)');
      }
    } catch (err: any) {
      setLookupStatus('error');
      setLookupMessage('Parcel geometry could not be retrieved. Please verify the land identifiers or delineate the boundary manually.');
      setIsOfficialCadastral(false);
    } finally {
      setLookupLoading(false);
    }
  };

  // 2b. Apply AI Extracted Details from Patta / ROR Document
  const handleApplyPattaDetails = (details: ExtractedPattaData, shouldAutoLocate: boolean = false) => {
    if (details.district) setDistrict(details.district);
    if (details.tahasil) setSubDistrict(details.tahasil);
    if (details.village) setVillage(details.village);
    if (details.khata_number) setKhataNumber(details.khata_number);
    if (details.plot_number) setPlotNumber(details.plot_number);
    if (details.area_acres) {
      setEnteredArea(details.area_acres.toString());
      setOfficialRecordedArea(details.area_acres);
    }
    if (details.land_classification) {
      const cls = details.land_classification.toLowerCase();
      if (cls.includes('paddy') || cls.includes('swarna')) {
        setCrop('Paddy (Swarna MTU)');
      } else {
        setCrop(`Paddy (${details.land_classification})`);
      }
    }

    if (shouldAutoLocate && details.plot_number) {
      handleCadastralLookup({
        district: details.district || district,
        tahasil: details.tahasil || subDistrict,
        village: details.village || village,
        khata_number: details.khata_number || khataNumber,
        plot_number: details.plot_number,
      });
    }
  };

  // Sync geodesic area from manual vertices into FIELD AREA unless user manually edited it
  const syncPolygonMetrics = (coords: [number, number][]) => {
    if (coords.length >= 3) {
      const areaM2 = computeGeodesicPolygonArea(coords);
      const acres = Number((areaM2 * 0.000247105).toFixed(2));
      setCalculatedAreaAcres(acres);
      if (!areaManuallyEditedRef.current) {
        setEnteredArea(acres > 0 ? acres.toString() : '');
      }
    } else {
      setCalculatedAreaAcres(0);
      if (!areaManuallyEditedRef.current) {
        setEnteredArea('');
      }
    }
  };

  // 3. Update Map Drawings during Manual Digitization (numbered draggable corner vertices 1, 2, 3, 4...)
  const updateMapDrawings = (coords: [number, number][], map: L.Map) => {
    setIsOfficialCadastral(false);
    setOfficialRecordedArea(null);
    setCadastralSource('Farmer GPS Demarcation (Awaiting Official Cadastral Survey Verification)');
    polygonCoordsRef.current = coords;

    // Clear old markers & centroid
    markersRef.current.forEach((m) => map.removeLayer(m));
    markersRef.current = [];
    if (centroidMarkerRef.current) {
      map.removeLayer(centroidMarkerRef.current);
      centroidMarkerRef.current = null;
    }

    // Draw numbered draggable corner markers (1, 2, 3, 4...)
    coords.forEach((coord, i) => {
      const cornerIcon = L.divIcon({
        className: 'custom-corner-vertex',
        html: `<div style="
          width: 22px;
          height: 22px;
          border-radius: 50%;
          background: #008C45;
          color: #FFFFFF;
          border: 2px solid #FFFFFF;
          box-shadow: 0 2px 6px rgba(0,0,0,0.45);
          display: flex;
          align-items: center;
          justify-content: center;
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
          font-size: 11px;
          font-weight: 700;
          cursor: grab;
        ">${i + 1}</div>`,
        iconSize: [22, 22],
        iconAnchor: [11, 11],
      });

      const cornerMarker = L.marker(coord, {
        draggable: true,
        icon: cornerIcon,
        zIndexOffset: 500 + i,
      }).addTo(map);

      cornerMarker.bindTooltip(`Corner ${i + 1} (drag to adjust)`, {
        direction: 'top',
        offset: [0, -10],
        className: 'font-mono text-[10px]',
      });

      const handleVertexDrag = () => {
        const pos = cornerMarker.getLatLng();
        const updated = [...polygonCoordsRef.current];
        updated[i] = [Number(pos.lat.toFixed(6)), Number(pos.lng.toFixed(6))];
        polygonCoordsRef.current = updated;
        setPolygonCoords(updated);

        if (drawnPolygonRef.current && updated.length >= 3) {
          drawnPolygonRef.current.setLatLngs(updated);
        }
        syncPolygonMetrics(updated);
      };

      cornerMarker.on('drag', handleVertexDrag);
      cornerMarker.on('dragend', handleVertexDrag);
      markersRef.current.push(cornerMarker);
    });

    // Redraw closed polygon if >= 3 points
    if (drawnPolygonRef.current) {
      map.removeLayer(drawnPolygonRef.current);
      drawnPolygonRef.current = null;
    }

    if (coords.length >= 3) {
      const poly = L.polygon(coords, {
        color: '#00E676',
        fillColor: '#008C45',
        fillOpacity: 0.32,
        weight: 3,
      }).addTo(map);
      drawnPolygonRef.current = poly;
    }

    syncPolygonMetrics(coords);
  };

  const computeGeodesicPolygonArea = (coords: [number, number][]): number => {
    if (coords.length < 3) return 0;
    const R = 6378137; // Earth radius in meters
    let total = 0;
    for (let i = 0; i < coords.length; i++) {
      const p1 = coords[i];
      const p2 = coords[(i + 1) % coords.length];
      const lat1 = (p1[0] * Math.PI) / 180;
      const lat2 = (p2[0] * Math.PI) / 180;
      const lon1 = (p1[1] * Math.PI) / 180;
      const lon2 = (p2[1] * Math.PI) / 180;
      total += (lon2 - lon1) * (2 + Math.sin(lat1) + Math.sin(lat2));
    }
    return Math.abs((total * R * R) / 2);
  };

  const handleResetDrawing = () => {
    polygonCoordsRef.current = [];
    setPolygonCoords([]);
    setCalculatedAreaAcres(0);
    setEnteredArea('');
    areaManuallyEditedRef.current = false;
    setLookupStatus('idle');
    setLookupMessage(null);
    setGpsBanner(null);
    setOfficialRecordedArea(null);
    setIsOfficialCadastral(false);
    if (mapInstanceRef.current) {
      clearParcelOverlays(mapInstanceRef.current);
      if (gpsMarkerRef.current) {
        mapInstanceRef.current.removeLayer(gpsMarkerRef.current);
        gpsMarkerRef.current = null;
      }
      if (gpsAccuracyCircleRef.current) {
        mapInstanceRef.current.removeLayer(gpsAccuracyCircleRef.current);
        gpsAccuracyCircleRef.current = null;
      }
    }
  };

  // 4. Submit Parcel to PostGIS
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (polygonCoords.length < 3) {
      setError('A valid boundary polygon requires at least 3 distinct boundary vertices. Tap 4 corners on the map or locate via My GPS.');
      return;
    }

    const finalArea = parseFloat(enteredArea) || calculatedAreaAcres;
    if (finalArea <= 0) {
      setError('Field area must be greater than 0 Acres.');
      return;
    }

    // Close polygon ring (lon, lat order for standard GeoJSON)
    const ring = polygonCoords.map((c) => [c[1], c[0]]);
    ring.push(ring[0]);
    const geojsonGeometry = {
      type: 'Polygon',
      coordinates: [ring],
    };

    setSubmitting(true);
    try {
      await api.post('/api/farmer/parcels', {
        khata_number: khataNumber.trim() || undefined,
        plot_number: plotNumber.trim() || undefined,
        state,
        district,
        sub_district: subDistrict,
        village,
        primary_crop: crop,
        area_acres: finalArea,
        geojson_geometry: geojsonGeometry,
        cadastral_source: cadastralSource,
      });

      onSuccess();
      onClose();
    } catch (err: any) {
      setError(err.message || 'Failed to save parcel to PostGIS. Please check inputs.');
    } finally {
      setSubmitting(false);
    }
  };

  if (!isOpen) return null;

  // Calculate area discrepancy if both official and entered exist
  const parsedEnteredArea = parseFloat(enteredArea) || 0;
  const hasAreaDiscrepancy = 
    officialRecordedArea !== null && 
    parsedEnteredArea > 0 && 
    Math.abs(officialRecordedArea - parsedEnteredArea) / officialRecordedArea > 0.15;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/60 backdrop-blur-xs" style={{ colorScheme: 'light' }}>
      <div className="bg-white text-[#172B22] w-full max-w-5xl rounded-2xl overflow-hidden shadow-2xl flex flex-col max-h-[94vh] border border-[#E2E9E4]">
        
        {/* Header */}
        <div className="p-4 sm:p-5 border-b border-[#E2E9E4] flex items-center justify-between bg-white shrink-0">
          <div>
            <div className="flex items-center gap-2">
              <h3 className="font-display font-bold text-lg text-[#172B22]">
                Cadastral Parcel Identification & Satellite Registration
              </h3>
              {isOfficialCadastral && (
                <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold bg-[#E6F4EA] text-[#008C45] border border-[#008C45]/20 flex items-center gap-1">
                  <ShieldCheck className="w-3 h-3" />
                  OFFICIAL BHULEKH BOUNDARY
                </span>
              )}
            </div>
            <p className="text-xs text-[#64746A] mt-0.5">
              Enter administrative land records to automatically resolve authoritative parcel boundaries, or delineate vertices manually on high-res satellite GIS.
            </p>
          </div>
          <button 
            type="button"
            onClick={onClose} 
            className="p-1.5 rounded-lg border border-[#E2E9E4] bg-white hover:bg-slate-50 text-slate-500 hover:text-slate-700 cursor-pointer transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Dynamic Alerts */}
        {error && (
          <div className="mx-5 mt-3 p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs flex items-center gap-2 shrink-0">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {lookupStatus === 'found' && lookupMessage && (
          <div className="mx-5 mt-3 p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs flex items-center gap-2 shrink-0">
            <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
            <span className="font-medium">{lookupMessage}</span>
          </div>
        )}

        {(lookupStatus === 'not_found' || lookupStatus === 'error') && lookupMessage && (
          <div className="mx-5 mt-3 p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-xs flex items-center gap-2 shrink-0">
            <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600" />
            <div>
              <span className="font-semibold">Cadastral Notice: </span>
              <span>{lookupMessage}</span>
            </div>
          </div>
        )}

        {gpsBanner && gpsBanner.type !== 'matched' && (
          <div
            className={`mx-5 mt-3 p-3 rounded-xl border text-xs flex items-center justify-between gap-2 shrink-0 ${
              gpsBanner.type === 'coarse' || gpsBanner.type === 'error'
                ? 'bg-amber-50 border-amber-200 text-amber-900'
                : 'bg-blue-50 border-blue-200 text-blue-900'
            }`}
          >
            <div className="flex items-center gap-2">
              {gpsBanner.type === 'coarse' || gpsBanner.type === 'error' ? (
                <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600" />
              ) : (
                <Crosshair className="w-4 h-4 shrink-0 text-blue-600" />
              )}
              <div>
                <span>{gpsBanner.text}</span>
                {gpsBanner.coordsLabel && (
                  <span
                    className={`ml-2 font-mono text-[10px] px-1.5 py-0.5 rounded ${
                      gpsBanner.type === 'coarse'
                        ? 'text-amber-800 bg-amber-100'
                        : 'text-blue-700 bg-blue-100'
                    }`}
                  >
                    {gpsBanner.coordsLabel}
                  </span>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setGpsBanner(null)}
              className="p-1 text-slate-500 hover:text-slate-800 cursor-pointer"
              aria-label="Dismiss GPS notice"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Content Body */}
        <div className="flex-1 overflow-y-auto grid grid-cols-1 lg:grid-cols-12 gap-0 bg-white">
          
          {/* Left Column: Form Details & Cadastral Controls */}
          <form onSubmit={handleSubmit} className="lg:col-span-5 p-5 space-y-3.5 text-xs border-r border-[#E2E9E4] bg-white overflow-y-auto">
            
            {/* Step 0: Upload Patta / ROR with AI Auto-Fill */}
            <PattaUploadSection onApplyExtractedDetails={handleApplyPattaDetails} />

            {/* Step 1: Database-Backed Administrative Hierarchy Selector (All 30 Odisha Districts) */}
            <AdministrativeHierarchySelector
              selectedDistrict={district}
              selectedTahasil={subDistrict}
              selectedVillage={village}
              onDistrictChange={setDistrict}
              onTahasilChange={setSubDistrict}
              onVillageChange={setVillage}
            />

            {/* Step 2: Cadastral Identifiers & Lookup */}
            <div className="space-y-2.5 pb-3 border-b border-[#E2E9E4]">
              <span className="text-[11px] font-mono uppercase font-bold text-[#172B22] flex items-center gap-1">
                <Search className="w-3.5 h-3.5 text-[#008C45]" />
                Land Record Identifiers
              </span>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[10px] font-mono uppercase font-semibold text-[#64746A] mb-1">
                    BHULEKH KHATA NO. <span className="text-slate-400 font-normal">(OPTIONAL)</span>
                  </label>
                  <input
                    type="text"
                    value={khataNumber}
                    onChange={(e) => setKhataNumber(e.target.value)}
                    placeholder="e.g. 299/611 or auto GPS ID"
                    className="w-full px-3 py-2 rounded-xl border border-[#CBD5E1] bg-white text-[#172B22] placeholder:text-slate-400 text-xs font-medium focus:outline-none focus:border-[#008C45] focus:ring-2 focus:ring-[#008C45]/15 transition-all shadow-2xs"
                  />
                </div>

                <div>
                  <label className="block text-[10px] font-mono uppercase font-semibold text-[#64746A] mb-1">
                    PLOT NO. (DAG) <span className="text-slate-400 font-normal">(OPTIONAL)</span>
                  </label>
                  <input
                    type="text"
                    value={plotNumber}
                    onChange={(e) => setPlotNumber(e.target.value)}
                    placeholder="e.g. 640/2536 or auto GPS ID"
                    className="w-full px-3 py-2 rounded-xl border border-[#CBD5E1] bg-white text-[#172B22] placeholder:text-slate-400 text-xs font-medium focus:outline-none focus:border-[#008C45] focus:ring-2 focus:ring-[#008C45]/15 transition-all shadow-2xs"
                  />
                </div>
              </div>

              {/* Dedicated Locate Land Parcel Button */}
              <button
                type="button"
                onClick={() => handleCadastralLookup()}
                disabled={lookupLoading}
                className="w-full py-2.5 px-3 rounded-xl bg-gradient-to-r from-[#008C45] to-[#006B36] hover:from-[#007a3c] hover:to-[#005c2e] text-white font-semibold flex items-center justify-center gap-2 shadow-xs disabled:opacity-50 cursor-pointer transition-all"
              >
                {lookupLoading ? (
                  <>
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    <span>Searching Official Cadastral Records...</span>
                  </>
                ) : (
                  <>
                    <Search className="w-3.5 h-3.5" />
                    <span>Locate Land Parcel on Satellite GIS</span>
                  </>
                )}
              </button>

              {/* Exact Coordinate Direct Jump (Decimal Lat/Lon or pasted DMS) */}
              <div className="pt-2 border-t border-slate-100 space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-[10px] font-mono uppercase font-semibold text-[#64746A]">
                    GO TO EXACT LAT / LON COORDINATES
                  </label>
                  <span className="text-[9px] font-mono text-slate-400">Decimal or DMS</span>
                </div>
                <div className="grid grid-cols-12 gap-1.5">
                  <input
                    type="text"
                    value={manualLat}
                    onChange={(e) => {
                      const val = e.target.value;
                      const autoPair = parseCoordinateInput(val);
                      if (autoPair) {
                        setManualLat(autoPair.lat.toFixed(6));
                        setManualLon(autoPair.lon.toFixed(6));
                      } else {
                        setManualLat(val);
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleManualLatLonJump();
                      }
                    }}
                    placeholder="Lat (e.g. 20.2588)"
                    className="col-span-5 px-2.5 py-1.5 rounded-lg border border-[#CBD5E1] bg-white text-[#172B22] placeholder:text-slate-400 text-[11px] font-mono focus:outline-none focus:border-[#008C45]"
                  />
                  <input
                    type="text"
                    value={manualLon}
                    onChange={(e) => setManualLon(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleManualLatLonJump();
                      }
                    }}
                    placeholder="Lon (e.g. 85.7884)"
                    className="col-span-4 px-2.5 py-1.5 rounded-lg border border-[#CBD5E1] bg-white text-[#172B22] placeholder:text-slate-400 text-[11px] font-mono focus:outline-none focus:border-[#008C45]"
                  />
                  <button
                    type="button"
                    onClick={handleManualLatLonJump}
                    className="col-span-3 px-2 py-1.5 rounded-lg bg-blue-50 hover:bg-blue-600 text-blue-700 hover:text-white border border-blue-200 font-semibold text-[11px] flex items-center justify-center gap-1 transition-colors cursor-pointer"
                    title="Fly satellite map and drop pin at these exact coordinates"
                  >
                    <Crosshair className="w-3 h-3 shrink-0" />
                    <span>Go</span>
                  </button>
                </div>
              </div>
            </div>

            {/* Step 3: Crop & Area Verification */}
            <div className="space-y-2.5 pb-2">
              <span className="text-[11px] font-mono uppercase font-bold text-[#172B22] flex items-center gap-1">
                <Compass className="w-3.5 h-3.5 text-[#008C45]" />
                Crop & Cadastral Area
              </span>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[10px] font-mono uppercase font-semibold text-[#64746A] mb-1">
                    PRIMARY CROP VARIETY
                  </label>
                  <select
                    value={crop}
                    onChange={(e) => setCrop(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded-lg border border-[#CBD5E1] bg-white text-[#172B22] text-xs font-medium focus:outline-none focus:border-[#008C45] focus:ring-2 focus:ring-[#008C45]/15 cursor-pointer shadow-2xs"
                  >
                    <option value="Paddy (Swarna MTU)" className="bg-white text-[#172B22]">Paddy (Swarna MTU-7029)</option>
                    <option value="Paddy (Pooja CR-1018)" className="bg-white text-[#172B22]">Paddy (Pooja CR-1018)</option>
                    <option value="Paddy (Sambha Mahsuri)" className="bg-white text-[#172B22]">Paddy (Sambha Mahsuri)</option>
                    <option value="Pulses (Moong / Biri)" className="bg-white text-[#172B22]">Pulses (Moong / Biri)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[10px] font-mono uppercase font-semibold text-[#64746A] mb-1">
                    FIELD AREA (ACRES) *
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    required
                    value={enteredArea}
                    onChange={(e) => {
                      areaManuallyEditedRef.current = e.target.value.trim() !== '';
                      setEnteredArea(e.target.value);
                    }}
                    placeholder="Auto-calculated from map"
                    className="w-full px-3 py-1.5 rounded-lg border border-[#CBD5E1] bg-white text-[#172B22] placeholder:text-slate-400 text-xs font-mono font-medium focus:outline-none focus:border-[#008C45] focus:ring-2 focus:ring-[#008C45]/15 transition-all shadow-2xs"
                  />
                </div>
              </div>

              {/* Area Discrepancy Alert */}
              {hasAreaDiscrepancy && (
                <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-[11px] flex items-center gap-2">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-600" />
                  <span>
                    Area Notice: Entered {enteredArea} Ac differs from official recorded {officialRecordedArea} Ac.
                  </span>
                </div>
              )}

              {/* Boundary Vertices Stats Card */}
              <div className="p-3 rounded-xl bg-[#F7F9F8] border border-[#E2E9E4] text-[11px] font-mono text-[#64746A] space-y-1">
                <div className="flex justify-between items-center">
                  <span>Boundary Vertices:</span>
                  <strong className={`font-semibold ${polygonCoords.length >= 3 ? 'text-[#008C45]' : 'text-amber-600'}`}>
                    {polygonCoords.length} points selected {polygonCoords.length < 3 ? '(Min 3 required)' : polygonCoords.length === 4 ? '· Quadrilateral Ready' : ''}
                  </strong>
                </div>
                <div className="flex justify-between items-center">
                  <span>Calculated Geodesic Area:</span>
                  <strong className="text-[#008C45] font-bold">{calculatedAreaAcres} Acres</strong>
                </div>
                {officialRecordedArea !== null && (
                  <div className="flex justify-between items-center pt-1 border-t border-slate-200">
                    <span>Official Bhulekh Area:</span>
                    <strong className="text-slate-800 font-semibold">{officialRecordedArea} Acres</strong>
                  </div>
                )}
              </div>
            </div>

            {/* Actions Toolbar */}
            <div className="pt-2 flex flex-wrap items-center justify-between gap-2 border-t border-[#E2E9E4]">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleUndoVertex}
                  disabled={polygonCoords.length === 0}
                  className="px-2.5 py-1.5 rounded-lg border border-[#E2E9E4] bg-white text-slate-700 hover:bg-slate-50 flex items-center gap-1 text-[11px] disabled:opacity-40 cursor-pointer shadow-2xs"
                  title="Undo last placed vertex"
                >
                  <Undo className="w-3 h-3" />
                  <span>Undo</span>
                </button>

                <button
                  type="button"
                  onClick={handleResetDrawing}
                  disabled={polygonCoords.length === 0}
                  className="px-2.5 py-1.5 rounded-lg border border-red-200 bg-white text-red-600 hover:bg-red-50 flex items-center gap-1 text-[11px] disabled:opacity-40 cursor-pointer shadow-2xs"
                  title="Clear all vertices"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>Clear</span>
                </button>

                <button
                  type="button"
                  onClick={handleLocateGPS}
                  disabled={gpsLoading}
                  className="px-2.5 py-1.5 rounded-lg border border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100 flex items-center gap-1 text-[11px] disabled:opacity-60 cursor-pointer shadow-2xs"
                  title="Acquire live GPS fix and run KYL-Odisha parcel lookup"
                >
                  {gpsLoading ? (
                    <RefreshCw className="w-3 h-3 text-blue-600 animate-spin" />
                  ) : (
                    <Crosshair className="w-3 h-3 text-blue-600" />
                  )}
                  <span>{gpsLoading ? 'Locating...' : 'My GPS'}</span>
                </button>
              </div>

              <button
                type="submit"
                disabled={submitting || polygonCoords.length < 3 || ((parseFloat(enteredArea) || calculatedAreaAcres) <= 0)}
                title={polygonCoords.length < 3 ? 'Tap at least 3 corner points or resolve parcel via My GPS / lookup' : ''}
                className="px-4 py-2 rounded-xl bg-gradient-to-r from-[#008C45] to-[#006B36] hover:from-[#007a3c] hover:to-[#005c2e] text-white font-semibold flex items-center gap-1.5 shadow-xs disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition-all"
              >
                {submitting ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                <span>Save to PostGIS</span>
              </button>
            </div>
          </form>

          {/* Right Column: Interactive Leaflet Map for Parcel Demarcation */}
          <div className="lg:col-span-7 flex flex-col bg-slate-900 relative min-h-[380px] lg:min-h-full">
            <div ref={mapContainerRef} className="w-full h-full min-h-[420px]" />
            
            {/* Top Floating Map Controls (left-14 clears Leaflet +/- zoom buttons) */}
            <div className="absolute top-3 left-14 right-3 flex flex-col gap-2 z-[1000] pointer-events-none">
              <div className="flex items-center justify-between gap-2">
                {/* Instruction Banner */}
                <div className="p-2 px-3 rounded-xl bg-black/75 backdrop-blur-md border border-white/20 text-white text-[11px] font-mono flex items-center gap-2 pointer-events-auto shadow-md min-w-0">
                  <Compass className="w-3.5 h-3.5 text-[#38ef7d] animate-spin-slow shrink-0" />
                  <span className="truncate">
                    {isOfficialCadastral 
                      ? `Cadastral Plot #${plotNumber} Resolved · WGS84`
                      : polygonCoords.length >= 3
                      ? `${polygonCoords.length} corners selected · Drag corners 1–${polygonCoords.length} to refine or Save to PostGIS`
                      : 'Tap 4 corner points around your field on the satellite map (min 3)'}
                  </span>
                </div>

                {/* Basemap Switcher */}
                <button
                  type="button"
                  onClick={toggleBasemap}
                  className="p-2 px-3 rounded-xl bg-white/90 hover:bg-white text-slate-800 text-[11px] font-semibold border border-slate-300 shadow-md flex items-center gap-1.5 cursor-pointer pointer-events-auto transition-all shrink-0"
                  title="Toggle Satellite / Streets"
                >
                  <Layers className="w-3.5 h-3.5 text-[#008C45]" />
                  <span className="capitalize">{activeBasemap === 'satellite' ? 'Streets' : 'Satellite'}</span>
                </button>
              </div>

              {/* Quick Place / Coordinate Pin Search (for laptops without hardware GPS) */}
              <div className="relative w-[300px] sm:w-[355px] pointer-events-auto">
                <form onSubmit={handlePlaceSearch} className="flex items-center gap-1 bg-white/95 rounded-xl border border-slate-300 shadow-md px-2.5 py-1">
                  <Search className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <input
                    type="text"
                    value={placeQuery}
                    onChange={(e) => {
                      setPlaceQuery(e.target.value);
                      if (placeNotFound) setPlaceNotFound(false);
                    }}
                    placeholder={'Place, lat/lon, or 28°33\'54.4"N 77°13\'04.1"E'}
                    className="w-full bg-transparent text-[11px] text-[#172B22] placeholder:text-slate-400 focus:outline-none py-0.5"
                  />
                  <button
                    type="submit"
                    disabled={placeSearching}
                    className="px-2 py-0.5 rounded-lg bg-[#008C45] hover:bg-[#007338] text-white text-[10px] font-semibold cursor-pointer disabled:opacity-50 shrink-0"
                  >
                    {placeSearching ? '...' : 'Go'}
                  </button>
                </form>
                {placeNotFound && (
                  <div className="mt-1 px-2.5 py-1.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-[10px] shadow-md">
                    Location not found. Try a village name, <span className="font-mono">20.2588, 85.7884</span>, or <span className="font-mono">28°33'54.4"N 77°13'04.1"E</span>.
                  </div>
                )}
                {placeResults.length > 0 && (
                  <div className="mt-1 rounded-xl bg-white border border-slate-200 shadow-lg max-h-40 overflow-y-auto divide-y divide-slate-100">
                    {placeResults.map((item, idx) => (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => {
                          setPlaceResults([]);
                          setPlaceQuery(item.display_name.split(',')[0]);
                          dropAndLookupPin(item.lat, item.lon, undefined, 18);
                        }}
                        className="w-full text-left px-2.5 py-1.5 text-[11px] text-slate-700 hover:bg-emerald-50 hover:text-[#008C45] cursor-pointer truncate"
                      >
                        {item.display_name}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Bottom Floating Legend */}
            <div className="absolute bottom-3 left-3 right-3 p-2 px-3 rounded-xl bg-black/80 backdrop-blur-md border border-white/10 text-white text-[10px] font-mono flex items-center justify-between z-10 pointer-events-none">
              <div className="flex items-center gap-3">
                <span className="flex items-center gap-1">
                  <span className="w-2.5 h-2.5 rounded-full bg-[#00E676] inline-block" />
                  <span>Selected Parcel</span>
                </span>
                <span className="flex items-center gap-1">
                  <span className="w-2.5 h-2.5 border border-dashed border-[#94A3B8] inline-block" />
                  <span>Cadastral Neighbors</span>
                </span>
              </div>
              <span className="text-[#38ef7d] font-bold">EPSG:4326</span>
            </div>
          </div>

        </div>

      </div>
    </div>
  );
};
