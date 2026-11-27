"use client";

import { useEffect, useRef } from "react";
import * as maplibregl from "maplibre-gl";

import { createMapClusterIndex, mapClusterLayout } from "@/lib/map-clusters";
import "maplibre-gl/dist/maplibre-gl.css";

interface PublicHydrant {
  id: string;
  lat: number;
  lng: number;
}

interface PublicMapLibreMapProps {
  hydrants?: PublicHydrant[];
}

const DEFAULT_CENTER: [number, number] = [121.0647, 14.6549];
const clusterLevel = (zoom: number) => Math.round(zoom);

function createOutlinedPin() {
  const element = document.createElement("div");
  element.setAttribute("aria-label", "Hydrant location");
  Object.assign(element.style, {
    width: "30px",
    height: "38px",
    backgroundImage: "url('/Hydrant%20Pin%20Gren.png')",
    backgroundSize: "contain",
    backgroundRepeat: "no-repeat",
    backgroundPosition: "center",
    pointerEvents: "none",
    // A light edge keeps nearby green pins distinguishable over each other
    // and over the map, without changing their operational colour.
    filter: "drop-shadow(1.5px 0 #ffffff) drop-shadow(-1.5px 0 #ffffff) drop-shadow(0 1.5px #ffffff) drop-shadow(0 -1.5px #ffffff) drop-shadow(0 2px 3px rgba(0,0,0,0.45))",
  });
  return element;
}

function createClusterBubble(count: number) {
  const element = document.createElement("button");
  element.type = "button";
  element.setAttribute("aria-label", `${count} hydrant locations. Select to zoom in.`);
  element.textContent = String(count);
  Object.assign(element.style, {
    width: "42px",
    height: "42px",
    borderRadius: "50%",
    border: "1.5px solid rgba(254,212,46,0.55)",
    background: "linear-gradient(135deg, rgba(254,212,46,0.38) 0%, rgba(254,212,46,0.16) 100%)",
    backdropFilter: "blur(8px)",
    boxShadow: "0 0 12px rgba(254,212,46,0.35), 0 3px 8px rgba(0,0,0,0.4)",
    color: "#e0353b",
    fontFamily: "Arial, sans-serif",
    fontWeight: "800",
    fontSize: "13px",
    textShadow: "0 1px 2px rgba(255,255,255,0.4)",
    cursor: "pointer",
    lineHeight: "1",
  });
  return element;
}

export default function PublicMapLibreMap({ hydrants = [] }: PublicMapLibreMapProps) {
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markersRef = useRef<maplibregl.Marker[]>([]);
  const hydrantsRef = useRef<PublicHydrant[]>([]);
  const refreshMarkersRef = useRef<(() => void) | null>(null);
  const clusterIndexRef = useRef<ReturnType<typeof createMapClusterIndex> | null>(null);

  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return;

    maplibregl.setWorkerUrl("/maplibre/maplibre-gl-worker.mjs");
    const map = new maplibregl.Map({
      container: mapContainerRef.current,
      style: "https://tiles.openfreemap.org/styles/liberty",
      center: DEFAULT_CENTER,
      zoom: 12,
      attributionControl: {},
    });

    map.addControl(new maplibregl.NavigationControl({ showCompass: false, showZoom: true }), "bottom-right");
    map.on("error", event => console.error("MapLibre error:", event.error));

    const refreshMarkers = () => {
      const index = clusterIndexRef.current;
      if (!index) return;

      markersRef.current.forEach(marker => marker.remove());
      markersRef.current = [];

      const layout = mapClusterLayout(index, clusterLevel(map.getZoom()));
      for (const hydrant of hydrantsRef.current) {
        if (layout.placement.get(hydrant.id)) continue;
        markersRef.current.push(
          new maplibregl.Marker({ element: createOutlinedPin(), anchor: "bottom" })
            .setLngLat([hydrant.lng, hydrant.lat])
            .addTo(map),
        );
      }

      for (const cluster of layout.clusters) {
        const bubble = createClusterBubble(cluster.count);
        bubble.addEventListener("click", event => {
          event.preventDefault();
          event.stopPropagation();
          map.flyTo({
            center: [cluster.lng, cluster.lat],
            zoom: Math.min(index.getClusterExpansionZoom(cluster.id), 18),
            speed: 1.35,
          });
        });
        markersRef.current.push(
          new maplibregl.Marker({ element: bubble, anchor: "center" })
            .setLngLat([cluster.lng, cluster.lat])
            .addTo(map),
        );
      }
    };

    refreshMarkersRef.current = refreshMarkers;
    map.on("zoomend", refreshMarkers);
    map.on("moveend", refreshMarkers);
    mapRef.current = map;

    return () => {
      map.off("zoomend", refreshMarkers);
      map.off("moveend", refreshMarkers);
      markersRef.current.forEach(marker => marker.remove());
      markersRef.current = [];
      refreshMarkersRef.current = null;
      map.remove();
      mapRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    hydrantsRef.current = hydrants;
    clusterIndexRef.current = hydrants.length > 0 ? createMapClusterIndex(hydrants) : null;
    refreshMarkersRef.current?.();

    if (!map || hydrants.length === 0) return;
    const bounds = new maplibregl.LngLatBounds();
    hydrants.forEach(hydrant => bounds.extend([hydrant.lng, hydrant.lat]));
    if (!bounds.isEmpty()) map.fitBounds(bounds, { padding: 70, maxZoom: 16, duration: 800 });
  }, [hydrants]);

  return <div ref={mapContainerRef} className="h-full w-full" />;
}